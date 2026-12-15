/** Backplane status v1. Only the status handler's two list routes are reachable. */
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { get, type IncomingMessage } from "node:http";
import { z } from "zod";
import { BackendError, type RawProject, type RawThread, type StatusBackend } from "./backend.js";
import { ConfigError } from "./config.js";
import { LIMITS, safeId } from "./policy.js";
import type { SourceInfo } from "./types.js";

const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 3000;
const TOKEN = /^bpst_[0-9a-f]{48}$/;
const TOKEN_BYTES = 53;
const MAX_FILE_BYTES = TOKEN_BYTES + 2; // optional CRLF

async function readTokenFile(path: string): Promise<string> {
  if (!process.getuid || !constants.O_NOFOLLOW) throw new Error();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1 ||
        ![0o400, 0o600].includes(info.mode & 0o7777) || info.size > MAX_FILE_BYTES) throw new Error();
    // 53 ASCII bytes with at most a single final LF or CRLF.
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead !== info.size) throw new Error();
    return buffer.toString("utf8", 0, bytesRead).replace(/\r?\n$/, "");
  } finally {
    await file.close();
  }
}

// Only validated values reach the adapter. In particular, don't let a reflected
// credential through a nominally public field such as an id, title or status.
const publicString = z.string().refine(value => !/bpst_/i.test(value));
const id = publicString.refine(value => safeId(value) !== null);
const count = z.number().int().nonnegative();
const common = { id, title: publicString, waiting: count, updatedAt: count.max(8.64e15) };
const project = z.object({ ...common, threadCount: count, running: count });
const thread = z.object({
  ...common,
  project: id,
  projectTitle: z.string(),
  state: z.enum(["working", "asking", "failed", "idle"]),
  // The hub uses "" for no signal. Never accept arbitrary text as a status.
  status: publicString.max(LIMITS.maxRawValueLength).regex(/^(?:[a-z][a-z0-9_-]*)?$/),
  archived: z.boolean(),
});
const envelope = { version: z.literal(1), scope: z.literal("status:read") };
// Bound row counts before validating each element of an untrusted array.
function rows<T extends z.ZodType>(schema: T, max: number) {
  return z.unknown().refine(value => Array.isArray(value) && value.length <= max).pipe(z.array(schema));
}
const projectsReply = z.object({ ...envelope, projects: rows(project, LIMITS.maxAllowlistSize) });
const threadsReply = z.object({ ...envelope, threads: rows(thread, 5000) });

function unique(rows: { id: string }[]): boolean {
  return new Set(rows.map(row => row.id)).size === rows.length;
}

export class LiveBackend implements StatusBackend {
  readonly #token: string;

  private constructor(private readonly port: number, token: string) {
    this.#token = token;
  }

  static async load(env: NodeJS.ProcessEnv): Promise<LiveBackend> {
    const port = env.BACKPLANE_STATUS_PORT ?? "3787";
    if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) {
      throw new ConfigError("Invalid status port.");
    }
    if (env.NODE_DEBUG) throw new ConfigError("Disable Node debug logging for live mode.");
    const token = env.BACKPLANE_STATUS_TOKEN;
    const file = env.BACKPLANE_STATUS_TOKEN_FILE;
    try {
      if (token !== undefined && file !== undefined) throw new Error();
      const value = file === undefined ? token : await readTokenFile(file);
      if (!value || !TOKEN.test(value)) throw new Error();
      return new LiveBackend(Number(port), value);
    } catch {
      throw new ConfigError("Provide one valid scoped status token via protected environment or private file.");
    }
  }

  // Service calls this immediately after a successful read. v1 has no capture
  // timestamp or build number. Don't cache or share timestamps across calls.
  sourceInfo(): SourceInfo {
    return { source: "native", synthetic: false, as_of: new Date().toISOString(), baseline: "Backplane status API v1" };
  }

  async listProjects(): Promise<RawProject[]> {
    const result = projectsReply.safeParse(await this.read());
    if (!result.success || !unique(result.data.projects)) throw new BackendError("unsupported_build");
    return result.data.projects.map(({ id, title, threadCount, running, waiting, updatedAt }) => ({
      id, title, threadCount, running, openAsks: waiting, updatedAt: updatedAt || undefined,
    }));
  }

  async listThreads(projectId: string): Promise<RawThread[]> {
    if (!id.safeParse(projectId).success) throw new BackendError("not_found");
    const result = threadsReply.safeParse(await this.read(projectId));
    if (!result.success || !unique(result.data.threads)) throw new BackendError("unsupported_build");
    return result.data.threads
      .filter(t => t.project === projectId && !t.archived)
      .map(({ id, title, project, state, status, waiting, updatedAt }) => ({
        id, title, project, state, status, openAsks: waiting, updatedAt: updatedAt || undefined,
      }));
  }

  private async read(projectId?: string): Promise<unknown> {
    // Req::param at this tag reads literal bytes (no percent decoding).
    // Validated IDs cannot contain query delimiters. Keep ':' intact.
    const path = projectId === undefined
      ? "/api/status/v1/projects"
      : `/api/status/v1/threads?project=${projectId}`;
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    try {
      // No DNS, global proxy agent, redirect handling, decompression or retries.
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        get({
          hostname: "127.0.0.1", port: this.port, path, agent: false, signal,
          headers: { Authorization: `Bearer ${this.#token}`, Accept: "application/json" },
        }, resolve).once("error", reject).once("close", () => reject(new Error()));
      });
      return await readReply(response, projectId !== undefined);
    } catch (error) {
      if (error instanceof BackendError) throw error;
      if (signal.aborted) throw new BackendError("timeout");
      if ((error as NodeJS.ErrnoException).code === "ECONNREFUSED") throw new BackendError("hub_unreachable");
      throw new BackendError("backend_error");
    }
  }
}

async function readReply(response: IncomingMessage, scoped: boolean): Promise<unknown> {
  try {
    const code = response.statusCode;
    if (code === 403 && scoped) throw new BackendError("not_found");
    if (code === 401 || code === 403) throw new BackendError("permission_denied");
    if (code === 404) throw new BackendError("unsupported_build");
    const contentType = response.headers["content-type"]?.split(";")[0].trim().toLowerCase();
    if (code !== 200 || contentType !== "application/json" ||
        response.headers["content-encoding"] || Number(response.headers["content-length"]) > MAX_BYTES) {
      throw new Error();
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of response) {
      bytes += chunk.length;
      if (bytes > MAX_BYTES) throw new Error();
      chunks.push(chunk);
    }
    if (!response.complete) throw new Error();
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } finally {
    response.destroy();
  }
}

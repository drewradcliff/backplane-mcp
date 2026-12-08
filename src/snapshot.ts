/**
 * Snapshot backend (PLAN.md §3 Path C): serves an owner-selected local status
 * snapshot file. The MCP process holds no credential and opens no connection;
 * it only reads the one file named by --snapshot.
 *
 * - The file is read once per launch with a bounded read. To pick up a new
 *   snapshot, restart the server.
 * - The format is small, versioned and strict: unknown fields, unsupported
 *   versions, duplicate ids and orphaned references are rejected, so tool,
 *   transcript or path data cannot ride along in extra fields.
 * - The snapshot is never presented as live. `source` is `export`, `as_of` is
 *   the snapshot's own `observed_at`, and nothing is refreshed or re-dated.
 * - If the file is removed or replaced after launch, every request fails
 *   closed (`backend_error`) until restart, rather than serving data the
 *   owner has withdrawn.
 * - Errors never include the file path or file contents.
 */
import { constants, type Stats } from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { z } from "zod";
import type { RawProject, RawThread, StatusBackend } from "./backend.js";
import { LIMITS, isRecord, safeId, safeTimestamp } from "./policy.js";
import type { SourceInfo } from "./types.js";

export const SNAPSHOT_SCHEMA = "backplane-mcp/status-snapshot";
export const SNAPSHOT_VERSION = 1;
export const MAX_SNAPSHOT_BYTES = 1024 * 1024;
export const MAX_SNAPSHOT_PROJECTS = LIMITS.maxAllowlistSize;
export const MAX_SNAPSHOT_THREADS = 5000;
/** observed_at may be at most this far ahead of the local clock at load time. */
export const MAX_OBSERVED_AT_SKEW_MS = 5 * 60_000;

/** Startup failure with a fixed message: never a path, value or file content. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotError";
  }
}

const id = z
  .string()
  .max(LIMITS.maxIdLength)
  .refine((value) => safeId(value) === value);
const title = z.string().min(1).max(LIMITS.maxTitleLength);
const timestamp = z.iso.datetime({ offset: true });
const count = z.number().int().min(0);
/** Upstream status/state tokens only (e.g. "finished", "idle"); no free text. */
const rawValue = z
  .string()
  .max(LIMITS.maxRawValueLength)
  .regex(/^[A-Za-z][A-Za-z0-9_-]*$/);

const SnapshotProjectSchema = z.strictObject({
  id,
  title,
  thread_count: count.nullable().optional(),
  open_asks: count.nullable().optional(),
  updated_at: timestamp.nullable().optional(),
});

const SnapshotThreadSchema = z.strictObject({
  id,
  project_id: id,
  title,
  raw_status: rawValue.nullable().optional(),
  raw_state: rawValue.nullable().optional(),
  open_asks: count.nullable().optional(),
  updated_at: timestamp.nullable().optional(),
  parent_id: id.nullable().optional(),
});

const SnapshotSchema = z.strictObject({
  schema: z.literal(SNAPSHOT_SCHEMA),
  version: z.literal(SNAPSHOT_VERSION),
  observed_at: timestamp,
  baseline: z.string().min(1).max(LIMITS.maxBaselineLength),
  projects: z.array(SnapshotProjectSchema).max(MAX_SNAPSHOT_PROJECTS),
  threads: z.array(SnapshotThreadSchema).max(MAX_SNAPSHOT_THREADS),
});

export type SnapshotData = {
  /** Normalized ISO 8601 form of the snapshot's observed_at. */
  readonly observedAt: string;
  readonly baseline: string;
  readonly projects: readonly RawProject[];
  readonly threads: readonly RawThread[];
};

/**
 * Validate snapshot text. Throws SnapshotError on any deviation from the
 * version 1 schema. Exported for tests; the server only uses SnapshotBackend.load.
 */
export function parseSnapshotText(text: string, nowMs: number = Date.now()): SnapshotData {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new SnapshotError("Snapshot file is not valid JSON.");
  }
  if (!isRecord(json) || json.schema !== SNAPSHOT_SCHEMA || json.version !== SNAPSHOT_VERSION) {
    throw new SnapshotError(
      `Snapshot schema marker or version is not supported. Expected "schema": "${SNAPSHOT_SCHEMA}", "version": ${SNAPSHOT_VERSION}.`,
    );
  }
  const parsed = SnapshotSchema.safeParse(json);
  if (!parsed.success) {
    throw new SnapshotError("Snapshot does not match the version 1 schema (unknown, missing or out-of-range fields).");
  }
  const data = parsed.data;

  const observedMs = Date.parse(data.observed_at);
  const observedAt = safeTimestamp(observedMs);
  if (observedAt === null || observedMs > nowMs + MAX_OBSERVED_AT_SKEW_MS) {
    throw new SnapshotError("Snapshot observed_at must be the actual capture time, not in the future.");
  }

  const projectIds = new Set<string>();
  for (const p of data.projects) {
    if (projectIds.has(p.id)) throw new SnapshotError("Snapshot has duplicate project ids.");
    projectIds.add(p.id);
  }
  const threadProject = new Map<string, string>();
  for (const t of data.threads) {
    if (threadProject.has(t.id)) throw new SnapshotError("Snapshot has duplicate thread ids.");
    if (!projectIds.has(t.project_id)) throw new SnapshotError("Snapshot has a thread whose project_id is not listed.");
    threadProject.set(t.id, t.project_id);
  }
  for (const t of data.threads) {
    if (t.parent_id === undefined || t.parent_id === null) continue;
    if (t.parent_id === t.id || threadProject.get(t.parent_id) !== t.project_id) {
      throw new SnapshotError("Snapshot has a parent_id that is not a thread in the same project.");
    }
  }

  // Build backend records field by field; nothing from the file is spread.
  const projects = data.projects.map((p) => {
    const record: RawProject = {
      id: p.id,
      title: p.title,
      threadCount: p.thread_count ?? undefined,
      openAsks: p.open_asks ?? undefined,
      updatedAt: p.updated_at ?? undefined,
    };
    return Object.freeze(record);
  });
  const threads = data.threads.map((t) => {
    const record: RawThread = {
      id: t.id,
      project: t.project_id,
      title: t.title,
      status: t.raw_status ?? undefined,
      state: t.raw_state ?? undefined,
      openAsks: t.open_asks ?? undefined,
      updatedAt: t.updated_at ?? undefined,
      parentId: t.parent_id ?? undefined,
    };
    return Object.freeze(record);
  });
  return Object.freeze({
    observedAt,
    baseline: data.baseline,
    projects: Object.freeze(projects),
    threads: Object.freeze(threads),
  });
}

type FileIdentity = { dev: number; ino: number; size: number; mtimeMs: number };

const identityOf = (s: Stats): FileIdentity => ({ dev: s.dev, ino: s.ino, size: s.size, mtimeMs: s.mtimeMs });

const sameFile = (a: FileIdentity, b: FileIdentity): boolean =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;

const NOT_SMALL_REGULAR_FILE = `Snapshot path must be a regular file (not a symlink) of 1 to ${MAX_SNAPSHOT_BYTES} bytes.`;

/**
 * Bounded read of a regular, non-symlink file. Fails if the file changes
 * identity or size between the checks and the read.
 */
async function readSnapshotFile(path: string): Promise<{ text: string; identity: FileIdentity }> {
  let before: Stats;
  try {
    before = await lstat(path);
  } catch {
    throw new SnapshotError("Snapshot file could not be read.");
  }
  if (!before.isFile() || before.size === 0 || before.size > MAX_SNAPSHOT_BYTES) {
    throw new SnapshotError(NOT_SMALL_REGULAR_FILE);
  }

  // O_NOFOLLOW refuses a symlink swapped in after lstat; O_NONBLOCK keeps a
  // swapped-in FIFO from blocking open. Both are no-ops for a regular file.
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  let handle: FileHandle;
  try {
    handle = await open(path, flags);
  } catch {
    throw new SnapshotError("Snapshot file could not be read.");
  }
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || !sameFile(identityOf(before), identityOf(opened))) {
      throw new SnapshotError("Snapshot file changed while being read.");
    }
    // Read at most size + 1 bytes so growth during the read is detected.
    const buffer = Buffer.alloc(opened.size + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    const after = await lstat(path);
    if (total !== opened.size || !sameFile(identityOf(opened), identityOf(after))) {
      throw new SnapshotError("Snapshot file changed while being read.");
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, total));
    } catch {
      throw new SnapshotError("Snapshot file is not valid UTF-8.");
    }
    return { text, identity: identityOf(opened) };
  } catch (err) {
    if (err instanceof SnapshotError) throw err;
    throw new SnapshotError("Snapshot file could not be read.");
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export class SnapshotBackend implements StatusBackend {
  /** Set once the file is found removed or replaced; stays set until restart. */
  private withdrawn = false;

  private constructor(
    private readonly path: string,
    private readonly identity: FileIdentity,
    private readonly data: SnapshotData,
  ) {}

  /** Read and validate the snapshot once. Throws SnapshotError (no path or content in the message). */
  static async load(path: string, nowMs: number = Date.now()): Promise<SnapshotBackend> {
    const { text, identity } = await readSnapshotFile(path);
    return new SnapshotBackend(path, identity, parseSnapshotText(text, nowMs));
  }

  get observedAt(): string {
    return this.data.observedAt;
  }

  get projectIds(): readonly string[] {
    return this.data.projects.map((p) => p.id);
  }

  sourceInfo(): SourceInfo {
    return { source: "export", synthetic: false, as_of: this.data.observedAt, baseline: this.data.baseline };
  }

  async listProjects(): Promise<readonly RawProject[]> {
    await this.assertUnchanged();
    return structuredClone(this.data.projects);
  }

  async listThreads(projectId: string): Promise<readonly RawThread[]> {
    await this.assertUnchanged();
    return structuredClone(this.data.threads.filter((t) => t.project === projectId));
  }

  /** Fail closed if the snapshot file was removed or replaced since launch. */
  private async assertUnchanged(): Promise<void> {
    if (!this.withdrawn) {
      try {
        if (sameFile(this.identity, identityOf(await lstat(this.path)))) return;
      } catch {
        // Absent or unreadable: treated as withdrawn.
      }
      this.withdrawn = true;
    }
    throw new Error("snapshot withdrawn");
  }
}

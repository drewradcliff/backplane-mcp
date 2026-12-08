import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RawProject, RawThread, StatusBackend } from "../src/backend.js";
import { FIXTURE_AS_OF } from "../src/fixtures.js";
import { SNAPSHOT_SCHEMA, SNAPSHOT_VERSION } from "../src/snapshot.js";
import type { SourceInfo } from "../src/types.js";

export const CANARY = "CANARY_7f3a9c";

/**
 * A deliberately misbehaving adapter: it returns threads from every project
 * regardless of the requested one, duplicates, malformed records, and
 * private extras seeded with a canary string. It records every call.
 */
export class ScriptedBackend implements StatusBackend {
  readonly calls: string[] = [];
  failWith: unknown = undefined;

  constructor(
    public projects: unknown[],
    public threads: unknown[],
    public info: SourceInfo = { source: "fixture", synthetic: true, as_of: FIXTURE_AS_OF, baseline: "test" },
  ) {}

  sourceInfo(): SourceInfo {
    return this.info;
  }

  async listProjects(): Promise<readonly RawProject[]> {
    this.calls.push("listProjects");
    if (this.failWith !== undefined) throw this.failWith;
    return this.projects as RawProject[];
  }

  async listThreads(projectId: string): Promise<readonly RawThread[]> {
    this.calls.push(`listThreads:${projectId}`);
    if (this.failWith !== undefined) throw this.failWith;
    return this.threads as RawThread[];
  }
}

export const SNAPSHOT_OBSERVED_AT = "2026-11-30T09:15:00.000Z";
export const SNAPSHOT_ALLOWLIST = ["snap-led"];

export type SnapshotFixture = {
  [key: string]: unknown;
  projects: Record<string, unknown>[];
  threads: Record<string, unknown>[];
};

/**
 * Synthetic version 1 status snapshot. Describes no real project. `snap-led`
 * is the approved project; `snap-unapproved` is deliberately left off
 * SNAPSHOT_ALLOWLIST.
 */
export function syntheticSnapshot(): SnapshotFixture {
  return {
    schema: SNAPSHOT_SCHEMA,
    version: SNAPSHOT_VERSION,
    observed_at: SNAPSHOT_OBSERVED_AT,
    baseline: "Backplane v0.16.5 data/1 (synthetic test snapshot)",
    projects: [
      { id: "snap-led", title: "Synthetic LED bring-up", thread_count: 3, open_asks: 1, updated_at: "2026-11-30T09:10:00.000Z" },
      { id: "snap-unapproved", title: "Synthetic project outside the allowlist", thread_count: 1, open_asks: 0, updated_at: null },
    ],
    threads: [
      { id: "led-01", project_id: "snap-led", title: "Blink pattern firmware", raw_status: "finished", raw_state: "idle", open_asks: 0, updated_at: "2026-11-30T09:10:00.000Z" },
      { id: "led-02", project_id: "snap-led", title: "Tune PWM duty cycle", raw_status: "active", raw_state: "working", open_asks: 0, updated_at: "2026-11-30T09:12:00Z", parent_id: "led-01" },
      { id: "led-03", project_id: "snap-led", title: "Pick series resistor", raw_status: null, raw_state: "asking", open_asks: 1, updated_at: "2026-11-30T10:14:00+01:00" },
      { id: "unapproved-01", project_id: "snap-unapproved", title: "Thread in an unapproved project", raw_status: "finished" },
    ],
  };
}

const tempDirs: string[] = [];

/** Write content to a new file in a fresh temp directory; returns the file path. */
export async function writeTempFile(name: string, content: unknown, dirPrefix = "backplane-mcp-test-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), dirPrefix));
  tempDirs.push(dir);
  const path = join(dir, name);
  await writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

/** Remove every directory created by writeTempFile in this test process. */
export async function removeTempFiles(): Promise<void> {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
}

export const HOSTILE_ALLOWLIST = ["p-allowed", "p-empty", "p-ghost"];

export function hostileBackend(): ScriptedBackend {
  return new ScriptedBackend(
    [
      {
        id: "p-allowed",
        title: "Allowed project",
        threadCount: 3,
        openAsks: 0,
        updatedAt: 1_700_000_000_000,
        root: `/Users/${CANARY}/work`,
        origin: `git@example.invalid:${CANARY}.git`,
        marks: [CANARY],
        style: { color: CANARY },
        token: CANARY,
      },
      { id: "p-denied", title: `Denied ${CANARY}`, root: CANARY },
      { id: "p-allowed", title: `Duplicate ${CANARY}` },
      { id: 42, title: `Bad id ${CANARY}` },
      { id: `p-allowed/../${CANARY}`, title: CANARY },
      null,
      "not-a-record",
      { id: "p-empty", title: "Allowed but empty" },
    ],
    [
      {
        id: "t-1",
        project: "p-allowed",
        title: "Running thread",
        status: "active",
        preview: CANARY,
        tool: { summary: CANARY, args: CANARY },
        agentOnly: CANARY,
        entries: [{ role: "assistant", text: CANARY }],
      },
      { id: "t-2", project: "p-allowed", title: "Done thread", status: "finished", parentId: "t-1", preview: CANARY },
      { id: "t-3", project: "p-denied", title: `Cross-project ${CANARY}`, status: "active" },
      { id: "t-4", title: `No project field ${CANARY}`, status: "active" },
      { id: "t-5", project: "p-allowed", title: `Archived ${CANARY}`, status: "finished", archived: true },
      { id: "t-6", project: "p-allowed", title: "Idle thread", state: "idle", parentId: "t-3" },
      { id: "t-7", project: "p-allowed", title: `Truthy archived ${CANARY}`, status: "active", archived: "yes" },
      { id: "t-1", project: "p-allowed", title: `Duplicate ${CANARY}`, status: "failed" },
      { id: "t-8", project: "P-ALLOWED", title: `Case-mismatched project ${CANARY}`, status: "active" },
    ],
  );
}

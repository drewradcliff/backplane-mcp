import type { RawProject, RawThread, StatusBackend } from "../src/backend.js";
import { FIXTURE_AS_OF } from "../src/fixtures.js";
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

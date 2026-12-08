/**
 * Backend seam. A backend supplies raw project/thread records; the policy
 * layer (policy.ts / service.ts) decides what, if anything, reaches a client.
 *
 * Shapes loosely follow the documented Backplane v0.16.5 `data/1` types
 * (PHONE-DATA.md). Backends may return extra fields (root, origin, preview,
 * ...); they are never copied to output. All values are treated as untrusted
 * and re-validated at runtime even though they are typed here.
 *
 * Implemented: FixtureBackend (fixtures.ts), NullBackend, and SnapshotBackend
 * (snapshot.ts, PLAN.md Path C). A future Path B adapter implements the same
 * interface.
 */
import type { BackendErrorCode, SourceInfo } from "./types.js";

export type RawProject = {
  id: string;
  title?: string;
  threadCount?: number;
  openAsks?: number;
  /** Epoch milliseconds or an ISO 8601 string. */
  updatedAt?: number | string;
  readonly [extra: string]: unknown;
};

export type RawThread = {
  id: string;
  /** Owning project id. Threads without it are dropped (fail closed). */
  project?: string;
  title?: string;
  state?: string;
  status?: string;
  openAsks?: number;
  updatedAt?: number | string;
  parentId?: string;
  archived?: boolean;
  readonly [extra: string]: unknown;
};

export interface StatusBackend {
  /** Provenance attached to every successful response. */
  sourceInfo(): SourceInfo;
  listProjects(): Promise<readonly RawProject[]>;
  /**
   * Threads for one project. The caller has already checked the allowlist and
   * re-checks each returned record's `project` field regardless.
   */
  listThreads(projectId: string): Promise<readonly RawThread[]>;
}

/** Typed failure a backend may throw. Anything else becomes `backend_error`. */
export class BackendError extends Error {
  constructor(readonly code: BackendErrorCode) {
    super(code);
    this.name = "BackendError";
  }
}

/** Default backend: no data source configured, so there is nothing to show. */
export class NullBackend implements StatusBackend {
  sourceInfo(): SourceInfo {
    return {
      source: "none",
      synthetic: false,
      as_of: null,
      baseline: "no backend configured",
    };
  }
  async listProjects(): Promise<readonly RawProject[]> {
    return [];
  }
  async listThreads(): Promise<readonly RawThread[]> {
    return [];
  }
}

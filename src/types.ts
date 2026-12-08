/**
 * Public (MCP-facing) output types. Everything here is what a client may see;
 * nothing else from a backend is ever copied into a response.
 */

export const THREAD_STATUSES = [
  "running",
  "waiting_for_user",
  "blocked",
  "stalled",
  "failed",
  "ready_for_review",
  "settled",
  "idle",
  "unknown",
] as const;
export type ThreadStatus = (typeof THREAD_STATUSES)[number];

/**
 * Where status data came from. `fixture`, `none` and `export` (an
 * owner-selected snapshot file, snapshot.ts) are implemented; `disposable`
 * and `native` are reserved for the backends named in PLAN.md §3.
 */
export const STATUS_SOURCES = ["fixture", "none", "disposable", "export", "native"] as const;
export type StatusSource = (typeof STATUS_SOURCES)[number];

export type SourceInfo = {
  source: StatusSource;
  /** True when the data is synthetic and does not describe any real project. */
  synthetic: boolean;
  /** When the backend's data was captured (ISO 8601), or null if there is no data. */
  as_of: string | null;
  /** Upstream baseline the data shapes follow. */
  baseline: string;
};

export type ProjectSummary = {
  id: string;
  title: string;
  thread_count: number | null;
  open_asks: number | null;
  updated_at: string | null;
};

export type ThreadSummary = {
  id: string;
  title: string;
  status: ThreadStatus;
  /** Which upstream field produced `status`, so clients can judge it. */
  status_reason: string;
  raw_status: string | null;
  raw_state: string | null;
  open_asks: number | null;
  updated_at: string | null;
  parent_id: string | null;
};

export type ListProjectsResult = SourceInfo & {
  projects: ProjectSummary[];
  next_cursor: string | null;
};

export type ListThreadsResult = SourceInfo & {
  project_id: string;
  threads: ThreadSummary[];
  next_cursor: string | null;
};

export type BackendErrorCode = "hub_unreachable" | "timeout" | "unsupported_build";
export type ErrorCode = "not_found" | "invalid_cursor" | "backend_error" | BackendErrorCode;

/**
 * Status normalization (PLAN.md §4). `status` wins over `state` when present.
 * `idle` is never promoted to completion: only `status: finished` yields
 * `ready_for_review`.
 */
import type { ThreadStatus } from "./types.js";

const BY_STATUS: ReadonlyMap<string, ThreadStatus> = new Map([
  ["active", "running"],
  ["waiting", "waiting_for_user"],
  ["blocked", "blocked"],
  ["stalled", "stalled"],
  ["failed", "failed"],
  ["finished", "ready_for_review"],
  ["settled", "settled"],
  ["inactive", "idle"],
]);

const BY_STATE: ReadonlyMap<string, ThreadStatus> = new Map([
  ["working", "running"],
  ["asking", "waiting_for_user"],
  ["failed", "failed"],
  ["idle", "idle"],
]);

export type NormalizedStatus = { status: ThreadStatus; reason: string };

/**
 * @param rawStatus sanitized upstream `status`, or null if absent
 * @param rawState sanitized upstream `state`, or null if absent
 * @param openAsks number of open asks (0 if unknown)
 */
export function normalizeStatus(
  rawStatus: string | null,
  rawState: string | null,
  openAsks: number,
): NormalizedStatus {
  let base: NormalizedStatus;
  if (rawStatus !== null) {
    const mapped = BY_STATUS.get(rawStatus);
    base = mapped
      ? { status: mapped, reason: `status=${rawStatus}` }
      : { status: "unknown", reason: "unrecognized status value" };
  } else if (rawState !== null) {
    const mapped = BY_STATE.get(rawState);
    base = mapped
      ? { status: mapped, reason: `state=${rawState} (no status reported)` }
      : { status: "unknown", reason: "unrecognized state value (no status reported)" };
  } else {
    base = { status: "unknown", reason: "no status or state reported" };
  }

  // Open asks mean the user is needed, unless the thread already failed
  // (keep the failure visible) or is already marked waiting.
  if (openAsks > 0 && base.status !== "failed" && base.status !== "waiting_for_user") {
    return { status: "waiting_for_user", reason: `open_asks=${openAsks}; ${base.reason}` };
  }
  return base;
}

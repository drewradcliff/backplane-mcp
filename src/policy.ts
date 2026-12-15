/**
 * Policy: project allowlist, bounds, and projection of untrusted backend
 * records into the public output shape. Output objects are built field by
 * field; backend records are never spread or copied.
 */
import { normalizeStatus } from "./status.js";
import type { ProjectSummary, SourceInfo, ThreadSummary } from "./types.js";
import { STATUS_SOURCES } from "./types.js";

export const LIMITS = {
  defaultPageSize: 20,
  maxPageSize: 50,
  maxIdLength: 128,
  maxTitleLength: 200,
  maxRawValueLength: 64,
  maxBaselineLength: 120,
  maxCursorLength: 512,
  maxAllowlistSize: 200,
} as const;

/** Server-side allowlist. Empty by default; never taken from tool arguments. */
export class ProjectAllowlist {
  private readonly ids: ReadonlySet<string>;

  constructor(ids: Iterable<string> = []) {
    // Copy so later mutation of the caller's array cannot widen access.
    this.ids = new Set(Array.from(ids).filter((id) => safeId(id) === id));
  }

  has(id: unknown): boolean {
    return typeof id === "string" && this.ids.has(id);
  }

  get size(): number {
    return this.ids.size;
  }
}

export function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return LIMITS.defaultPageSize;
  return Math.min(LIMITS.maxPageSize, Math.max(1, Math.trunc(limit)));
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export function safeId(value: unknown): string | null {
  return typeof value === "string" && value.length <= LIMITS.maxIdLength && ID_PATTERN.test(value)
    ? value
    : null;
}

// C0/C1 controls, zero-width chars, line/paragraph separators, bidi overrides, BOM.
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;

/** Strip control/bidi characters, collapse whitespace, cap length. Null if empty or not a string. */
export function safeText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(UNSAFE_CHARS, " ").replace(/\s+/g, " ").trim();
  if (cleaned.length === 0) return null;
  const chars = Array.from(cleaned);
  return chars.length > maxLength ? `${chars.slice(0, maxLength - 1).join("")}…` : cleaned;
}

export function safeCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

const MAX_EPOCH_MS = 8.64e15;

export function safeTimestamp(value: unknown): string | null {
  let ms: number;
  if (typeof value === "number") ms = value;
  else if (typeof value === "string" && value.length <= 40) ms = Date.parse(value);
  else return null;
  if (!Number.isFinite(ms) || ms < 0 || ms > MAX_EPOCH_MS) return null;
  return new Date(ms).toISOString();
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validate backend provenance; returns null if it is not well formed. */
export function safeSourceInfo(info: unknown): SourceInfo | null {
  if (!isRecord(info)) return null;
  const source = (STATUS_SOURCES as readonly unknown[]).includes(info.source)
    ? (info.source as SourceInfo["source"])
    : null;
  if (source === null) return null;
  return {
    source,
    synthetic: info.synthetic === true,
    as_of: safeTimestamp(info.as_of),
    baseline: safeText(info.baseline, LIMITS.maxBaselineLength) ?? "unspecified",
  };
}

/** A backend record (RawProject / RawThread) before validation. */
export type UntrustedRecord = Readonly<Record<string, unknown>>;

export function toProjectSummary(raw: UntrustedRecord): ProjectSummary | null {
  const id = safeId(raw.id);
  if (id === null) return null;
  const running = safeCount(raw.running);
  return {
    id,
    title: safeText(raw.title, LIMITS.maxTitleLength) ?? "(untitled)",
    thread_count: safeCount(raw.threadCount),
    ...(running !== null ? { running } : {}),
    open_asks: safeCount(raw.openAsks),
    updated_at: safeTimestamp(raw.updatedAt),
  };
}

/**
 * @param sameProjectIds ids of all threads verified to belong to the same
 *   project; `parent_id` is only exposed if it refers to one of them.
 */
export function toThreadSummary(
  raw: UntrustedRecord,
  sameProjectIds: ReadonlySet<string>,
  source: SourceInfo["source"],
): ThreadSummary | null {
  const id = safeId(raw.id);
  if (id === null) return null;
  const rawStatus = safeText(raw.status, LIMITS.maxRawValueLength);
  const rawState = safeText(raw.state, LIMITS.maxRawValueLength);
  const openAsks = safeCount(raw.openAsks);
  const { status, reason } = normalizeStatus(rawStatus, rawState, openAsks ?? 0, source);
  const parentId = safeId(raw.parentId);
  return {
    id,
    title: safeText(raw.title, LIMITS.maxTitleLength) ?? "(untitled)",
    status,
    status_reason: reason,
    raw_status: rawStatus,
    raw_state: rawState,
    open_asks: openAsks,
    updated_at: safeTimestamp(raw.updatedAt),
    parent_id: parentId !== null && sameProjectIds.has(parentId) ? parentId : null,
  };
}

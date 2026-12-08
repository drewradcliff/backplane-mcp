/**
 * Opaque keyset cursors. A cursor records the tool, the project (for
 * list_threads) and the last id returned. Results are ordered by id, so a
 * cursor stays valid when items are added or removed: no duplicates, and
 * nothing that existed throughout is skipped.
 *
 * Cursors are not secrets and grant nothing: every request is re-checked
 * against the allowlist before a cursor is even decoded.
 */
import { LIMITS, isRecord, safeId } from "./policy.js";

export type CursorScope =
  | { tool: "list_projects" }
  | { tool: "list_threads"; projectId: string };

const CURSOR_VERSION = 1;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

function scopeProject(scope: CursorScope): string | null {
  return scope.tool === "list_threads" ? scope.projectId : null;
}

export function encodeCursor(scope: CursorScope, afterId: string): string {
  const payload = { v: CURSOR_VERSION, t: scope.tool, p: scopeProject(scope), a: afterId };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeCursor(
  cursor: string,
  scope: CursorScope,
): { ok: true; afterId: string } | { ok: false } {
  if (cursor.length === 0 || cursor.length > LIMITS.maxCursorLength || !BASE64URL.test(cursor)) {
    return { ok: false };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return { ok: false };
  }
  if (
    !isRecord(payload) ||
    payload.v !== CURSOR_VERSION ||
    payload.t !== scope.tool ||
    payload.p !== scopeProject(scope)
  ) {
    return { ok: false };
  }
  const afterId = safeId(payload.a);
  return afterId === null ? { ok: false } : { ok: true, afterId };
}

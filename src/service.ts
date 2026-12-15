/**
 * Tool logic, independent of MCP. Every call re-applies the allowlist and
 * re-validates backend output; nothing is cached between requests.
 */
import { BackendError, type StatusBackend } from "./backend.js";
import { decodeCursor, encodeCursor, type CursorScope } from "./cursor.js";
import {
  type ProjectAllowlist,
  clampLimit,
  isRecord,
  safeId,
  safeSourceInfo,
  toProjectSummary,
  toThreadSummary,
} from "./policy.js";
import type {
  ErrorCode,
  ListProjectsResult,
  ListThreadsResult,
  ProjectSummary,
  ThreadSummary,
} from "./types.js";

export type ServiceDeps = {
  backend: StatusBackend;
  allowlist: ProjectAllowlist;
};

export type ServiceResult<T> = { ok: true; value: T } | { ok: false; error: ErrorCode };

export type PageInput = { cursor?: string; limit?: number };

const fail = (error: ErrorCode): { ok: false; error: ErrorCode } => ({ ok: false, error });

/** Call the backend; never let its error text (which may contain secrets) escape. */
async function callBackend(fn: () => Promise<unknown>): Promise<ServiceResult<unknown[]>> {
  try {
    const value = await fn();
    return Array.isArray(value) ? { ok: true, value } : fail("backend_error");
  } catch (err) {
    return fail(err instanceof BackendError ? err.code : "backend_error");
  }
}

function backendSource(deps: ServiceDeps) {
  try {
    return safeSourceInfo(deps.backend.sourceInfo());
  } catch {
    return null;
  }
}

function resolveCursor(cursor: string | undefined, scope: CursorScope): ServiceResult<string | null> {
  if (cursor === undefined) return { ok: true, value: null };
  const decoded = decodeCursor(cursor, scope);
  return decoded.ok ? { ok: true, value: decoded.afterId } : fail("invalid_cursor");
}

function paginate<T extends { id: string }>(
  items: T[],
  afterId: string | null,
  limit: number,
  scope: CursorScope,
): { items: T[]; next_cursor: string | null } {
  const sorted = [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const remaining = afterId === null ? sorted : sorted.filter((item) => item.id > afterId);
  const page = remaining.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page,
    next_cursor: remaining.length > limit && last ? encodeCursor(scope, last.id) : null,
  };
}

export async function listProjects(
  deps: ServiceDeps,
  input: PageInput,
): Promise<ServiceResult<ListProjectsResult>> {
  const scope: CursorScope = { tool: "list_projects" };
  const after = resolveCursor(input.cursor, scope);
  if (!after.ok) return after;

  const raw = await callBackend(() => deps.backend.listProjects());
  if (!raw.ok) return raw;
  const info = backendSource(deps);
  if (info === null) return fail("backend_error");

  const seen = new Set<string>();
  const visible: ProjectSummary[] = [];
  for (const record of raw.value) {
    if (!isRecord(record)) continue;
    const id = safeId(record.id);
    if (id === null || !deps.allowlist.has(id) || seen.has(id)) continue;
    const summary = toProjectSummary(record);
    if (summary === null) continue;
    seen.add(id);
    visible.push(summary);
  }

  const page = paginate(visible, after.value, clampLimit(input.limit), scope);
  return { ok: true, value: { ...info, projects: page.items, next_cursor: page.next_cursor } };
}

export async function listThreads(
  deps: ServiceDeps,
  input: PageInput & { project_id: string },
): Promise<ServiceResult<ListThreadsResult>> {
  const projectId = input.project_id;
  // Denied and nonexistent projects must be indistinguishable: same error,
  // and a denied project never reaches the backend.
  if (!deps.allowlist.has(projectId)) return fail("not_found");

  const projects = await callBackend(() => deps.backend.listProjects());
  if (!projects.ok) return projects;
  if (!projects.value.some((p) => isRecord(p) && p.id === projectId)) return fail("not_found");

  const scope: CursorScope = { tool: "list_threads", projectId };
  const after = resolveCursor(input.cursor, scope);
  if (!after.ok) return after;

  const raw = await callBackend(() => deps.backend.listThreads(projectId));
  if (!raw.ok) return raw;
  const info = backendSource(deps);
  if (info === null) return fail("backend_error");

  // Re-check ownership of every record; missing `project` fails closed.
  const owned = raw.value.filter(
    (t): t is Record<string, unknown> & { id: string } => isRecord(t) && t.project === projectId && safeId(t.id) !== null &&
      (t.archived === undefined || t.archived === false),
  );
  const ownedIds = new Set(owned.map((t) => t.id));

  const seen = new Set<string>();
  const visible: ThreadSummary[] = [];
  for (const record of owned) {
    if (seen.has(record.id)) continue;
    const summary = toThreadSummary(record, ownedIds, info.source);
    if (summary === null) continue;
    seen.add(summary.id);
    visible.push(summary);
  }

  const page = paginate(visible, after.value, clampLimit(input.limit), scope);
  return {
    ok: true,
    value: { ...info, project_id: projectId, threads: page.items, next_cursor: page.next_cursor },
  };
}

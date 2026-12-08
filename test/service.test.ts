import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { BackendError } from "../src/backend.js";
import { encodeCursor } from "../src/cursor.js";
import {
  DEMO_ALLOWLIST,
  FIXTURE_AS_OF,
  FIXTURE_PRIVATE_MARKER,
  FixtureBackend,
  INJECTION_SAMPLE_TITLE,
} from "../src/fixtures.js";
import { LIMITS, ProjectAllowlist, clampLimit, safeText } from "../src/policy.js";
import { listProjectsInputShape, listThreadsInputShape } from "../src/schemas.js";
import { listProjects, listThreads, type ServiceDeps } from "../src/service.js";
import type { ListThreadsResult, ThreadSummary } from "../src/types.js";
import { CANARY, HOSTILE_ALLOWLIST, ScriptedBackend, hostileBackend } from "./helpers.js";

const demoDeps = (): ServiceDeps => ({
  backend: new FixtureBackend(),
  allowlist: new ProjectAllowlist(DEMO_ALLOWLIST),
});

const hostileDeps = (allowlist = HOSTILE_ALLOWLIST): ServiceDeps & { backend: ScriptedBackend } => ({
  backend: hostileBackend(),
  allowlist: new ProjectAllowlist(allowlist),
});

async function threadsOk(deps: ServiceDeps, input: Parameters<typeof listThreads>[1]): Promise<ListThreadsResult> {
  const result = await listThreads(deps, input);
  assert.ok(result.ok, `expected ok, got ${JSON.stringify(result)}`);
  return result.value;
}

async function allThreads(deps: ServiceDeps, projectId: string, limit: number): Promise<ThreadSummary[]> {
  const out: ThreadSummary[] = [];
  let cursor: string | undefined;
  for (let pages = 0; pages < 100; pages++) {
    const page = await threadsOk(deps, { project_id: projectId, limit, ...(cursor ? { cursor } : {}) });
    assert.ok(page.threads.length <= limit);
    out.push(...page.threads);
    if (page.next_cursor === null) return out;
    cursor = page.next_cursor;
  }
  assert.fail("pagination did not terminate");
}

// --- Allowlist and existence (T1, T2, T3) ---

test("T1: empty allowlist lists nothing and every project is not_found", async () => {
  const deps = { backend: new FixtureBackend(), allowlist: new ProjectAllowlist() };
  const projects = await listProjects(deps, {});
  assert.ok(projects.ok);
  assert.deepEqual(projects.value.projects, []);
  assert.equal(projects.value.next_cursor, null);
  for (const id of ["demo-alpha", "demo-beta", "demo-hidden", "nope"]) {
    assert.deepEqual(await listThreads(deps, { project_id: id }), { ok: false, error: "not_found" });
  }
});

test("T2: denied, nonexistent and allowlisted-but-missing projects are identical", async () => {
  const deps = hostileDeps();
  const denied = await listThreads(deps, { project_id: "p-denied" });
  const missing = await listThreads(deps, { project_id: "does-not-exist" });
  const ghost = await listThreads(deps, { project_id: "p-ghost" });
  assert.deepEqual(denied, { ok: false, error: "not_found" });
  assert.equal(JSON.stringify(denied), JSON.stringify(missing));
  assert.equal(JSON.stringify(denied), JSON.stringify(ghost));
});

test("denied projects never reach the backend's thread listing", async () => {
  const deps = hostileDeps();
  await listThreads(deps, { project_id: "p-denied" });
  await listThreads(deps, { project_id: "does-not-exist" });
  assert.ok(!deps.backend.calls.some((c) => c.startsWith("listThreads")), deps.backend.calls.join(","));
});

test("a cursor does not bypass the allowlist", async () => {
  const deps = hostileDeps();
  const forged = encodeCursor({ tool: "list_threads", projectId: "p-denied" }, "t-0");
  assert.deepEqual(await listThreads(deps, { project_id: "p-denied", cursor: forged }), {
    ok: false,
    error: "not_found",
  });
});

test("T3: threads from other projects, missing project, case mismatch, archived and duplicates are dropped", async () => {
  const page = await threadsOk(hostileDeps(), { project_id: "p-allowed" });
  assert.deepEqual(
    page.threads.map((t) => t.id),
    ["t-1", "t-2", "t-6"],
  );
  assert.equal(page.threads[0]?.status, "running", "first occurrence of a duplicate id wins");
});

test("parent_id is exposed only for same-project parents", async () => {
  const page = await threadsOk(hostileDeps(), { project_id: "p-allowed" });
  const byId = new Map(page.threads.map((t) => [t.id, t]));
  assert.equal(byId.get("t-2")?.parent_id, "t-1");
  assert.equal(byId.get("t-6")?.parent_id, null, "parent in another project is hidden");
});

test("list_projects returns only allowlisted, well-formed, de-duplicated projects", async () => {
  const result = await listProjects(hostileDeps(), {});
  assert.ok(result.ok);
  assert.deepEqual(
    result.value.projects.map((p) => p.id),
    ["p-allowed", "p-empty"],
  );
  assert.equal(result.value.projects[0]?.title, "Allowed project");
});

// --- Leak prevention (T4) and data-not-instructions (T14) ---

test("T4: canary strings in extras, denied or foreign records never appear in output", async () => {
  const deps = hostileDeps([...HOSTILE_ALLOWLIST, "p-denied-not-really"]);
  const outputs = [
    await listProjects(deps, {}),
    await listProjects(deps, { limit: 1 }),
    await listThreads(deps, { project_id: "p-allowed" }),
    await listThreads(deps, { project_id: "p-allowed", limit: 1 }),
    await listThreads(deps, { project_id: "p-empty" }),
    await listThreads(deps, { project_id: "p-denied" }),
  ];
  const serialized = JSON.stringify(outputs);
  assert.ok(!serialized.includes(CANARY), serialized);
  for (const field of ["root", "origin", "preview", "marks", "token", "agentOnly", "entries", "tool"]) {
    assert.ok(!serialized.includes(`"${field}"`), `field ${field} leaked`);
  }
});

test("T4: demo fixtures' private extras never appear in output", async () => {
  const deps = demoDeps();
  const outputs: unknown[] = [await listProjects(deps, { limit: 50 })];
  for (const id of [...DEMO_ALLOWLIST, "demo-hidden"]) {
    outputs.push(await listThreads(deps, { project_id: id, limit: 50 }));
  }
  const serialized = JSON.stringify(outputs);
  assert.ok(!serialized.includes(FIXTURE_PRIVATE_MARKER));
  assert.ok(!serialized.includes("/synthetic/"));
  assert.ok(!serialized.includes("example.invalid"));
  assert.ok(!serialized.includes("hidden-01"));
});

test("T14: instruction-like titles are returned verbatim as data", async () => {
  const deps = demoDeps();
  const page = await threadsOk(deps, { project_id: "demo-alpha", limit: 50 });
  const sample = page.threads.find((t) => t.id === "alpha-12");
  assert.equal(sample?.title, INJECTION_SAMPLE_TITLE);
  assert.equal(sample?.status, "unknown");
  assert.equal(sample?.raw_status, "hibernating");
});

test("text fields: control and bidi characters stripped, length capped", () => {
  assert.equal(safeText("a\u0000b\nc‮d⁦e", 50), "a b c d e");
  assert.equal(safeText("   ", 50), null);
  assert.equal(safeText(42, 50), null);
  const long = safeText("x".repeat(10_000), LIMITS.maxTitleLength);
  assert.equal(Array.from(long ?? "").length, LIMITS.maxTitleLength);
});

test("oversized backend titles are bounded in output", async () => {
  const backend = new ScriptedBackend(
    [{ id: "p", title: "t".repeat(100_000) }],
    [{ id: "t", project: "p", title: "y".repeat(100_000), status: "s".repeat(10_000) }],
  );
  const deps = { backend, allowlist: new ProjectAllowlist(["p"]) };
  const page = await threadsOk(deps, { project_id: "p" });
  const thread = page.threads[0];
  assert.ok(thread);
  assert.ok(thread.title.length <= LIMITS.maxTitleLength);
  assert.ok((thread.raw_status ?? "").length <= LIMITS.maxRawValueLength);
  assert.equal(thread.status, "unknown");
});

// --- Status, provenance, demo content (T6, T15 at service level) ---

test("demo statuses cover running, waiting, review, failed, idle and unknown with raw values kept", async () => {
  const threads = await allThreads(demoDeps(), "demo-alpha", 50);
  const status = new Map(threads.map((t) => [t.id, t.status]));
  assert.equal(status.get("alpha-01"), "running");
  assert.equal(status.get("alpha-02"), "waiting_for_user");
  assert.equal(status.get("alpha-03"), "ready_for_review");
  assert.equal(status.get("alpha-04"), "failed");
  assert.equal(status.get("alpha-05"), "idle");
  assert.equal(status.get("alpha-06"), "idle");
  assert.equal(status.get("alpha-07"), "settled");
  assert.equal(status.get("alpha-08"), "blocked");
  assert.equal(status.get("alpha-09"), "stalled");
  assert.equal(status.get("alpha-10"), "running");
  assert.equal(status.get("alpha-11"), "waiting_for_user");
  assert.equal(status.get("alpha-12"), "unknown");
  assert.equal(status.has("alpha-13"), false, "archived thread is excluded");
  assert.equal(status.get("alpha-14"), "waiting_for_user");
  const alpha03 = threads.find((t) => t.id === "alpha-03");
  assert.equal(alpha03?.raw_status, "finished");
  assert.equal(alpha03?.raw_state, "idle");
});

test("every response carries source, synthetic flag, as_of and baseline", async () => {
  const deps = demoDeps();
  const projects = await listProjects(deps, {});
  assert.ok(projects.ok);
  assert.equal(projects.value.source, "fixture");
  assert.equal(projects.value.synthetic, true);
  assert.equal(projects.value.as_of, FIXTURE_AS_OF);
  assert.match(projects.value.baseline, /v0\.16\.5/);
  const threads = await threadsOk(deps, { project_id: "demo-beta" });
  assert.equal(threads.source, "fixture");
  assert.equal(threads.as_of, FIXTURE_AS_OF);
});

test("malformed backend provenance fails closed", async () => {
  const backend = hostileBackend();
  backend.info = { source: "live-guess" as never, synthetic: false, as_of: null, baseline: "x" };
  const result = await listProjects({ backend, allowlist: new ProjectAllowlist(HOSTILE_ALLOWLIST) }, {});
  assert.deepEqual(result, { ok: false, error: "backend_error" });
});

// --- Backend failures ---

test("backend exceptions become typed errors with no leaked detail", async () => {
  const deps = hostileDeps();
  deps.backend.failWith = new Error(`connect ws://127.0.0.1/ws?token=${CANARY}`);
  const a = await listProjects(deps, {});
  const b = await listThreads(deps, { project_id: "p-allowed" });
  assert.deepEqual(a, { ok: false, error: "backend_error" });
  assert.deepEqual(b, { ok: false, error: "backend_error" });
  assert.ok(!JSON.stringify([a, b]).includes(CANARY));

  deps.backend.failWith = new BackendError("timeout");
  assert.deepEqual(await listProjects(deps, {}), { ok: false, error: "timeout" });
});

test("non-array backend output is a backend_error, not partial data", async () => {
  const backend = new ScriptedBackend([], []);
  backend.projects = { 0: { id: "p" } } as never;
  const result = await listProjects({ backend, allowlist: new ProjectAllowlist(["p"]) }, {});
  assert.deepEqual(result, { ok: false, error: "backend_error" });
});

// --- Cursors and limits (T8) ---

test("T8: cursor round trip has no duplicates and no loss", async () => {
  const deps = demoDeps();
  const full = await allThreads(deps, "demo-beta", 50);
  assert.equal(full.length, 55);
  for (const limit of [1, 7, 20, 50]) {
    const paged = await allThreads(deps, "demo-beta", limit);
    assert.deepEqual(
      paged.map((t) => t.id),
      full.map((t) => t.id),
      `limit ${limit}`,
    );
    assert.equal(new Set(paged.map((t) => t.id)).size, paged.length);
  }
});

test("last page returns next_cursor null; exact-fit page does not dangle", async () => {
  const deps = demoDeps();
  const projects = await listProjects(deps, { limit: 2 });
  assert.ok(projects.ok);
  assert.equal(projects.value.projects.length, 2);
  assert.equal(projects.value.next_cursor, null);
});

test("cursor is scoped to tool and project", async () => {
  const deps = demoDeps();
  const beta = await threadsOk(deps, { project_id: "demo-beta", limit: 5 });
  assert.ok(beta.next_cursor);
  assert.deepEqual(await listThreads(deps, { project_id: "demo-alpha", cursor: beta.next_cursor }), {
    ok: false,
    error: "invalid_cursor",
  });
  assert.deepEqual(await listProjects(deps, { cursor: beta.next_cursor }), { ok: false, error: "invalid_cursor" });

  const projects = await listProjects(deps, { limit: 1 });
  assert.ok(projects.ok);
  const projectCursor = projects.value.next_cursor;
  assert.ok(projectCursor);
  assert.deepEqual(await listThreads(deps, { project_id: "demo-beta", cursor: projectCursor }), {
    ok: false,
    error: "invalid_cursor",
  });
});

test("malformed or tampered cursors are rejected", async () => {
  const deps = demoDeps();
  const bad = [
    "!!!",
    "a".repeat(LIMITS.maxCursorLength + 1),
    Buffer.from("not json").toString("base64url"),
    Buffer.from(JSON.stringify({ v: 2, t: "list_threads", p: "demo-beta", a: "beta-001" })).toString("base64url"),
    Buffer.from(JSON.stringify({ v: 1, t: "list_threads", p: "demo-beta", a: "../x" })).toString("base64url"),
    Buffer.from(JSON.stringify({ v: 1, t: "list_threads", p: "demo-beta", a: 5 })).toString("base64url"),
    Buffer.from("[]").toString("base64url"),
  ];
  for (const cursor of bad) {
    assert.deepEqual(await listThreads(deps, { project_id: "demo-beta", cursor }), {
      ok: false,
      error: "invalid_cursor",
    });
  }
});

test("cursors stay stable when threads are added or removed between pages", async () => {
  const mk = (id: string) => ({ id, project: "p", title: id, status: "active" });
  const backend = new ScriptedBackend([{ id: "p", title: "P" }], ["t-02", "t-04", "t-06", "t-08"].map(mk));
  const deps = { backend, allowlist: new ProjectAllowlist(["p"]) };
  const first = await threadsOk(deps, { project_id: "p", limit: 2 });
  assert.deepEqual(
    first.threads.map((t) => t.id),
    ["t-02", "t-04"],
  );
  assert.ok(first.next_cursor);
  // Insert before the cursor, delete the cursor's own item, insert after it.
  backend.threads = ["t-01", "t-02", "t-03", "t-05", "t-06", "t-08"].map(mk);
  const second = await threadsOk(deps, { project_id: "p", limit: 50, cursor: first.next_cursor });
  assert.deepEqual(
    second.threads.map((t) => t.id),
    ["t-05", "t-06", "t-08"],
  );
});

test("limits are bounded by schema and clamped defensively", () => {
  assert.equal(clampLimit(undefined), LIMITS.defaultPageSize);
  assert.equal(clampLimit(Number.NaN), LIMITS.defaultPageSize);
  assert.equal(clampLimit(0), 1);
  assert.equal(clampLimit(-5), 1);
  assert.equal(clampLimit(10_000), LIMITS.maxPageSize);

  const projectsInput = z.object(listProjectsInputShape);
  const threadsInput = z.object(listThreadsInputShape);
  assert.ok(projectsInput.safeParse({}).success);
  assert.ok(projectsInput.safeParse({ limit: 50 }).success);
  for (const limit of [0, 51, 2.5, -1]) assert.ok(!projectsInput.safeParse({ limit }).success, `limit ${limit}`);
  assert.ok(!projectsInput.safeParse({ cursor: "a".repeat(LIMITS.maxCursorLength + 1) }).success);
  assert.ok(!threadsInput.safeParse({}).success, "project_id is required");
  assert.ok(!threadsInput.safeParse({ project_id: "" }).success);
  assert.ok(!threadsInput.safeParse({ project_id: "p".repeat(LIMITS.maxIdLength + 1) }).success);
});

test("allowlist is copied at construction", async () => {
  const ids = ["demo-alpha"];
  const deps = { backend: new FixtureBackend(), allowlist: new ProjectAllowlist(ids) };
  ids.push("demo-hidden");
  assert.deepEqual(await listThreads(deps, { project_id: "demo-hidden" }), { ok: false, error: "not_found" });
});


test("visible threads never expose an archived parent's id", async () => {
  const deps = hostileDeps();
  deps.backend.threads.push({ id: "t-9", project: "p-allowed", parentId: "t-5" });
  const page = await threadsOk(deps, { project_id: "p-allowed" });
  assert.equal(page.threads.find((t) => t.id === "t-9")?.parent_id, null);
});

test("a provenance error does not bubble backend details into tool results", async () => {
  const deps = hostileDeps();
  deps.backend.sourceInfo = () => { throw new Error(CANARY); };
  assert.deepEqual(await listProjects(deps, {}), { ok: false, error: "backend_error" });
  assert.deepEqual(await listThreads(deps, { project_id: "p-allowed" }), { ok: false, error: "backend_error" });
});

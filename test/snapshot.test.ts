/**
 * PLAN.md Path C: owner-selected status snapshot file. All data here is
 * synthetic (test/helpers.ts syntheticSnapshot); files live in temp dirs.
 */
import assert from "node:assert/strict";
import { mkdir, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { ProjectAllowlist } from "../src/policy.js";
import { listProjects, listThreads, type ServiceDeps } from "../src/service.js";
import {
  MAX_SNAPSHOT_BYTES,
  SNAPSHOT_SCHEMA,
  SnapshotBackend,
  SnapshotError,
  parseSnapshotText,
} from "../src/snapshot.js";
import {
  CANARY,
  SNAPSHOT_ALLOWLIST,
  SNAPSHOT_OBSERVED_AT,
  type SnapshotFixture,
  removeTempFiles,
  syntheticSnapshot,
  writeTempFile,
} from "./helpers.js";

after(removeTempFiles);

/** A fixed "now" one hour after the synthetic observed_at. */
const NOW = Date.parse(SNAPSHOT_OBSERVED_AT) + 60 * 60_000;

async function loadSynthetic(snapshot: unknown = syntheticSnapshot()): Promise<{ path: string; backend: SnapshotBackend }> {
  const path = await writeTempFile("snapshot.json", snapshot);
  return { path, backend: await SnapshotBackend.load(path, NOW) };
}

const deps = (backend: SnapshotBackend, allow: readonly string[] = SNAPSHOT_ALLOWLIST): ServiceDeps => ({
  backend,
  allowlist: new ProjectAllowlist(allow),
});

function isSafeSnapshotError(...forbidden: string[]) {
  return (err: unknown): boolean => {
    assert.ok(err instanceof SnapshotError, `expected SnapshotError, got ${String(err)}`);
    for (const value of forbidden) assert.ok(!err.message.includes(value), `error message leaked ${value}`);
    return true;
  };
}

// --- Normal mapping and provenance ---

test("snapshot: finished thread is ready_for_review; source is export, not synthetic, observed time kept", async () => {
  const { backend } = await loadSynthetic();
  const d = deps(backend);

  const projects = await listProjects(d, {});
  assert.ok(projects.ok);
  assert.equal(projects.value.source, "export");
  assert.equal(projects.value.synthetic, false);
  assert.equal(projects.value.as_of, SNAPSHOT_OBSERVED_AT);
  assert.match(projects.value.baseline, /synthetic test snapshot/);
  assert.deepEqual(projects.value.projects, [
    { id: "snap-led", title: "Synthetic LED bring-up", thread_count: 3, open_asks: 1, updated_at: "2026-11-30T09:10:00.000Z" },
  ]);

  const threads = await listThreads(d, { project_id: "snap-led" });
  assert.ok(threads.ok);
  assert.equal(threads.value.source, "export");
  assert.equal(threads.value.as_of, SNAPSHOT_OBSERVED_AT, "as_of is the snapshot's observed_at, not load time");
  const byId = new Map(threads.value.threads.map((t) => [t.id, t]));
  assert.deepEqual(byId.get("led-01"), {
    id: "led-01",
    title: "Blink pattern firmware",
    status: "ready_for_review",
    status_reason: "status=finished",
    raw_status: "finished",
    raw_state: "idle",
    open_asks: 0,
    updated_at: "2026-11-30T09:10:00.000Z",
    parent_id: null,
  });
  assert.equal(byId.get("led-02")?.status, "running");
  assert.equal(byId.get("led-02")?.parent_id, "led-01");
  assert.equal(byId.get("led-03")?.status, "waiting_for_user");
  assert.equal(byId.get("led-03")?.updated_at, "2026-11-30T09:14:00.000Z", "offset timestamps are normalized");
});

// --- Unapproved scope ---

test("snapshot: projects outside the --config allowlist are invisible and indistinguishable from missing", async () => {
  const { backend } = await loadSynthetic();
  const d = deps(backend);

  const projects = await listProjects(d, { limit: 50 });
  assert.ok(projects.ok);
  assert.deepEqual(
    projects.value.projects.map((p) => p.id),
    ["snap-led"],
  );
  const unapproved = await listThreads(d, { project_id: "snap-unapproved" });
  const missing = await listThreads(d, { project_id: "no-such-project" });
  assert.deepEqual(unapproved, { ok: false, error: "not_found" });
  assert.equal(JSON.stringify(unapproved), JSON.stringify(missing));

  const serialized = JSON.stringify([projects, unapproved, await listThreads(d, { project_id: "snap-led", limit: 50 })]);
  assert.ok(!serialized.includes("unapproved-01"));
  assert.ok(!serialized.includes("outside the allowlist"));

  const empty = deps(backend, []);
  const none = await listProjects(empty, {});
  assert.ok(none.ok);
  assert.deepEqual(none.value.projects, []);
  assert.deepEqual(await listThreads(empty, { project_id: "snap-led" }), { ok: false, error: "not_found" });
});

// --- Schema failures ---

const withProject = (fields: Record<string, unknown>) => (s: SnapshotFixture): unknown => {
  s.projects[0] = { ...s.projects[0], ...fields };
  return s;
};
const withThread = (fields: Record<string, unknown>) => (s: SnapshotFixture): unknown => {
  s.threads[0] = { ...s.threads[0], ...fields };
  return s;
};
const without = (key: string) => (s: SnapshotFixture): unknown => {
  const copy: Record<string, unknown> = { ...s };
  delete copy[key];
  return copy;
};
const pushing = (list: "projects" | "threads", record: Record<string, unknown>) => (s: SnapshotFixture): unknown => {
  s[list].push(record);
  return s;
};

const SCHEMA_FAILURES: [string, (s: SnapshotFixture) => unknown][] = [
  ["unknown top-level field", (s) => ({ ...s, extra: CANARY })],
  ["unknown project field (root)", withProject({ root: `/Users/${CANARY}/work` })],
  ["unknown project field (origin)", withProject({ origin: `git@${CANARY}.invalid:x.git` })],
  ["unknown thread field (preview)", withThread({ preview: CANARY })],
  ["unknown thread field (tool)", withThread({ tool: { args: CANARY } })],
  ["unknown thread field (entries)", withThread({ entries: [{ role: "assistant", text: CANARY }] })],
  ["unknown thread field (status, not raw_status)", withThread({ status: "finished" })],
  ["wrong schema marker", (s) => ({ ...s, schema: `other/${CANARY}` })],
  ["missing schema marker", without("schema")],
  ["unsupported version 2", (s) => ({ ...s, version: 2 })],
  ["version as string", (s) => ({ ...s, version: "1" })],
  ["missing observed_at", without("observed_at")],
  ["observed_at not a timestamp", (s) => ({ ...s, observed_at: CANARY })],
  ["observed_at without timezone", (s) => ({ ...s, observed_at: "2026-11-30T09:15:00" })],
  ["observed_at in the future", (s) => ({ ...s, observed_at: new Date(NOW + 60 * 60_000).toISOString() })],
  ["missing baseline", without("baseline")],
  ["missing projects", without("projects")],
  ["duplicate project id", pushing("projects", { id: "snap-led", title: CANARY })],
  ["duplicate thread id", pushing("threads", { id: "led-01", project_id: "snap-led", title: CANARY })],
  ["orphan thread project", pushing("threads", { id: "orphan-01", project_id: `ghost-${CANARY}`, title: "x" })],
  ["orphan parent_id", withThread({ parent_id: "no-such-thread" })],
  ["parent_id in another project", withThread({ parent_id: "unapproved-01" })],
  ["parent_id is self", withThread({ parent_id: "led-01" })],
  ["path-like id", withThread({ id: `../${CANARY}` })],
  ["missing thread project_id", withThread({ project_id: undefined })],
  ["free-text raw_status", withThread({ raw_status: `finished: ${CANARY} said done` })],
  ["oversized title", withThread({ title: "t".repeat(10_000) })],
  ["negative count", withProject({ open_asks: -1 })],
  ["fractional count", withProject({ thread_count: 1.5 })],
  ["projects not an array", (s) => ({ ...s, projects: { 0: s.projects[0] } })],
  ["top-level array", (s) => [s]],
];

test("snapshot schema failures are rejected with generic errors", () => {
  assert.doesNotThrow(() => parseSnapshotText(JSON.stringify(syntheticSnapshot()), NOW));
  for (const [name, mutate] of SCHEMA_FAILURES) {
    const text = JSON.stringify(mutate(syntheticSnapshot()));
    assert.throws(() => parseSnapshotText(text, NOW), isSafeSnapshotError(CANARY), name);
  }
  for (const text of ["", "not json", `{"schema": "${SNAPSHOT_SCHEMA}", ${CANARY}`, "null"]) {
    assert.throws(() => parseSnapshotText(text, NOW), isSafeSnapshotError(CANARY));
  }
});

test("unsupported version gets its own message", () => {
  const text = JSON.stringify({ ...syntheticSnapshot(), version: 99 });
  assert.throws(() => parseSnapshotText(text, NOW), (err: unknown) => {
    return err instanceof SnapshotError && /version is not supported/.test(err.message) && !err.message.includes("99");
  });
});

// --- File handling: bounded read, fail closed ---

test("snapshot file: absent, directory, symlink, empty, oversized and non-UTF-8 fail closed without echoing the path", async () => {
  const good = await writeTempFile("snapshot.json", syntheticSnapshot(), `bp-${CANARY}-`);
  const dir = dirname(good);

  const absent = join(dir, "absent.json");
  await assert.rejects(SnapshotBackend.load(absent, NOW), isSafeSnapshotError(CANARY, dir));

  const subdir = join(dir, "subdir");
  await mkdir(subdir);
  await assert.rejects(SnapshotBackend.load(subdir, NOW), isSafeSnapshotError(CANARY, dir));

  const link = join(dir, "link.json");
  await symlink(good, link);
  await assert.rejects(SnapshotBackend.load(link, NOW), isSafeSnapshotError(CANARY, dir));

  const empty = join(dir, "empty.json");
  await writeFile(empty, "");
  await assert.rejects(SnapshotBackend.load(empty, NOW), isSafeSnapshotError(CANARY, dir));

  const big = join(dir, "big.json");
  await writeFile(big, `${JSON.stringify(syntheticSnapshot())}${" ".repeat(MAX_SNAPSHOT_BYTES)}`);
  await assert.rejects(SnapshotBackend.load(big, NOW), isSafeSnapshotError(CANARY, dir));

  const binary = join(dir, "binary.json");
  await writeFile(binary, Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
  await assert.rejects(SnapshotBackend.load(binary, NOW), isSafeSnapshotError(CANARY, dir));

  // The good file itself loads.
  assert.equal((await SnapshotBackend.load(good, NOW)).observedAt, SNAPSHOT_OBSERVED_AT);
});

test("snapshot file removed after launch: requests fail closed", async () => {
  const { path, backend } = await loadSynthetic();
  const d = deps(backend);
  assert.ok((await listProjects(d, {})).ok);
  await unlink(path);
  assert.deepEqual(await listProjects(d, {}), { ok: false, error: "backend_error" });
  assert.deepEqual(await listThreads(d, { project_id: "snap-led" }), { ok: false, error: "backend_error" });
});

test("snapshot file replaced or edited after launch: requests fail closed and stay failed until restart", async () => {
  const replaced = await loadSynthetic();
  const replacement = join(dirname(replaced.path), "next.json");
  await writeFile(replacement, JSON.stringify(syntheticSnapshot()));
  await rename(replacement, replaced.path);
  assert.deepEqual(await listProjects(deps(replaced.backend), {}), { ok: false, error: "backend_error" });

  const edited = await loadSynthetic();
  const changed = syntheticSnapshot();
  changed.baseline = "edited in place with a different length";
  await writeFile(edited.path, JSON.stringify(changed));
  const d = deps(edited.backend);
  assert.deepEqual(await listThreads(d, { project_id: "snap-led" }), { ok: false, error: "backend_error" });
  assert.deepEqual(await listProjects(d, {}), { ok: false, error: "backend_error" }, "stays withdrawn");
});

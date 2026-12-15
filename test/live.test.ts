import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, readFile, symlink, writeFile } from "node:fs/promises";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ConfigError, loadConfig, parseArgs } from "../src/config.js";
import { LiveBackend } from "../src/live.js";
import type { ListProjectsResult, ListThreadsResult } from "../src/types.js";
import { CANARY, removeTempFiles, writeTempFile } from "./helpers.js";

after(removeTempFiles);
const entry = fileURLToPath(new URL("../src/index.js", import.meta.url));
const preload = new URL("./mock-hub.js", import.meta.url).href;
const token = "bpst_" + "a1".repeat(24);
const auth = { BACKPLANE_STATUS_TOKEN: token };
const projectId = "hello:led";
const allow = () => writeTempFile("allow.json", { allowedProjects: [projectId, "missing"] });
const version = { version: 1, scope: "status:read" };
const extras = { root: CANARY, preview: CANARY, entries: [CANARY], args: CANARY, token, parentId: "a", openAsks: 567 };
const project = {
  id: projectId, title: "LED", threadCount: 7, running: 1, waiting: 2, updatedAt: 1700000000000, ...extras,
};
const thread = {
  id: "a", project: projectId, projectTitle: CANARY, title: "Blink", state: "working",
  status: "active", waiting: 0, archived: false, updatedAt: project.updatedAt, ...extras,
};
const projects = { body: { ...version, projects: [project, { ...project, id: "outside", title: CANARY }] } };
const threads = { body: { ...version, threads: [
  thread,
  { ...thread, id: "b", state: "asking", status: "blocked", waiting: 2 },
  { ...thread, id: "c", state: "failed", status: "settled" },
  { ...thread, id: "d", state: "idle", status: "" },
  { ...thread, id: "e", state: "idle", status: "finished" },
  { ...thread, id: "f", state: "working", status: "stalled" },
  { ...thread, id: "g", state: "working", status: "inactive" },
  { ...thread, id: "x", title: CANARY, archived: true },
  { ...thread, id: "y", title: CANARY, project: "outside" },
] } };

test("live requires explicit valid local scope and excludes all other modes", async () => {
  for (const args of [[], ["--demo"], ["--demo", "--config", "x"], ["--snapshot", "x", "--config", "x"],
    ["--live", "--config", "x"], ["--config", "x", "--token", token]]) {
    assert.throws(() => parseArgs(["--live", ...args]), ConfigError);
  }
  for (const allowedProjects of [[], [projectId, "bad&includeArchived=1"], [token]]) {
    const file = await writeTempFile("allow.json", { allowedProjects });
    await assert.rejects(loadConfig(["--live", "--config", file]), ConfigError);
  }
});

test("live rejects invalid ports, ambient/full credentials, unsafe files and ambiguous settings", async () => {
  const path = await writeTempFile(CANARY, token + "\n");
  const file = { BACKPLANE_STATUS_TOKEN_FILE: path };
  const reject = async (env: NodeJS.ProcessEnv) => assert.rejects(LiveBackend.load(env),
    (e: unknown) => e instanceof ConfigError && !e.message.includes(CANARY) && !e.message.includes(token));
  for (const port of ["", "0", "-1", "65536", "80/", "http://localhost", "3787@invalid", "3787?token=x"]) {
    await reject({ ...auth, BACKPLANE_STATUS_PORT: port });
  }
  for (const value of ["", CANARY, "bpst_abc", token + "\n", token + "x", token + " a", "Bearer " + token]) {
    await reject({ BACKPLANE_STATUS_TOKEN: value });
  }
  await reject({ BACKPLANE_HUB_TOKEN: CANARY });
  await reject({ ...auth, NODE_DEBUG: "http" });
  await reject({ ...auth, ...file });
  await chmod(path, 0o644);
  await reject(file);
  await chmod(path, 0o400);
  await LiveBackend.load(file);
  await symlink(path, path + ".link");
  await reject({ BACKPLANE_STATUS_TOKEN_FILE: path + ".link" });
  await chmod(path, 0o600);
  await writeFile(path, token + "\n" + CANARY);
  await reject(file);
  const child = spawnSync(process.execPath, [entry, "--live", "--config", await allow()], { env: file, encoding: "utf8" });
  assert.equal(child.status, 1);
  assert.equal(child.stdout, "");
  assert.match(child.stderr, /scoped status token/);
  assert.ok(!child.stderr.includes(path) && !child.stderr.includes(token) && !child.stderr.includes(CANARY));
});

async function withHub(env: Record<string, string>, run: (ctx: {
  call: (name: string, args?: Record<string, unknown>) => Promise<CallToolResult>;
  serve: (p: unknown, t?: unknown) => Promise<void>;
  trace: () => Promise<string[]>;
}) => Promise<void>) {
  const script = await writeTempFile("replies.json", { projects, threads });
  const log = await writeTempFile("requests", "");
  const transport = new StdioClientTransport({
    command: process.execPath, args: ["--import", preload, entry, "--live", "--config", await allow()],
    stderr: "pipe", env: { ...env, MOCK_SCRIPT: script, MOCK_TRACE: log },
  });
  let stderr = "";
  transport.stderr?.on("data", chunk => { stderr += chunk; });
  const client = new Client({ name: "live-test", version: "1" });
  const trace = async () => (await readFile(log, "utf8")).trim().split("\n").slice(1);
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), ["list_projects", "list_threads"]);
    assert.ok(tools.every(t => t.annotations?.readOnlyHint));
    await run({
      trace,
      serve: (projects, threads) => writeFile(script, JSON.stringify({ projects, threads })),
      call: async (name, args = {}) => {
        const result = await client.callTool({ name, arguments: args }) as CallToolResult;
        const output = JSON.stringify(result);
        assert.ok(!output.includes(CANARY) && !output.includes(token));
        return result;
      },
    });
    console.log("Mock hub transport:", (await readFile(log, "utf8")).split("\n")[0]);
    assert.ok((await trace()).every(r => r === "projects" || r === "threads"));
  } finally {
    await client.close();
    assert.ok(!stderr.includes(CANARY) && !stderr.includes(token));
    assert.match(stderr, /^backplane-mcp: live mode, [^\n]+\n$/);
  }
}

function errorCode(result: CallToolResult): string {
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent, undefined);
  const item = result.content[0];
  assert.ok(item.type === "text");
  return JSON.parse(item.text).error.code;
}

test("stdio live reads intersect grants, project only public fields, and refresh on each call", async () => {
  await withHub(auth, async ({ call, serve, trace }) => {
    const denied = await call("list_threads", { project_id: "outside" });
    assert.equal(errorCode(denied), "not_found");
    assert.deepEqual(await trace(), []);
    assert.deepEqual(await call("list_threads", { project_id: "missing" }), denied);
    const before = Date.now();
    const first = await call("list_projects");
    const p = first.structuredContent as ListProjectsResult;
    assert.equal(p.source, "native");
    assert.equal(p.synthetic, false);
    assert.equal(p.baseline, "Backplane status API v1");
    assert.ok(Date.parse(p.as_of!) >= before && Date.parse(p.as_of!) <= Date.now());
    const updated_at = new Date(project.updatedAt).toISOString();
    assert.deepEqual(p.projects, [
      { id: projectId, title: "LED", thread_count: 7, running: 1, open_asks: 2, updated_at },
    ]);
    const result = await call("list_threads", { project_id: projectId });
    const data = result.structuredContent as ListThreadsResult;
    assert.equal(data.source, "native");
    assert.equal(data.project_id, projectId);
    assert.deepEqual(data.threads.map(t => t.status),
      ["running", "waiting_for_user", "failed", "idle", "ready_for_review", "stalled", "running"]);
    assert.deepEqual(data.threads[1], {
      id: "b", title: "Blink", raw_state: "asking", raw_status: "blocked", open_asks: 2,
      parent_id: null, updated_at, status: "waiting_for_user", status_reason: "state=asking",
    });
    assert.equal(data.threads[3].raw_status, null);
    await serve({ body: { ...version, projects: [{ ...project, title: "Changed", updatedAt: 0 }] } });
    const refreshed = (await call("list_projects")).structuredContent as ListProjectsResult;
    assert.equal(refreshed.projects[0].title, "Changed");
    assert.equal(refreshed.projects[0].updated_at, null);
    assert.ok(Date.parse(refreshed.as_of!) > Date.parse(p.as_of!));
    assert.deepEqual(await trace(), ["projects", "projects", "projects", "threads", "projects"]);
  });
});

test("stdio live file token, revocation, scope denial, malformed and unsafe responses", async () => {
  const path = await writeTempFile(CANARY, token + "\n");
  await chmod(path, 0o600);
  await withHub({ BACKPLANE_STATUS_TOKEN_FILE: path }, async ({ call, serve, trace }) => {
    const list = () => call("list_threads", { project_id: projectId });
    assert.equal((await list()).isError, undefined);
    const forbidden = { code: 403, body: { error: CANARY, token } };
    await serve(projects, forbidden);
    assert.deepEqual(await list(), await call("list_threads", { project_id: "outside" }));
    for (const code of [401, 403]) {
      await serve({ ...forbidden, code });
      assert.equal(errorCode(await call("list_projects")), "permission_denied");
    }
    await serve(projects, { ...forbidden, code: 401 });
    assert.equal(errorCode(await list()), "permission_denied");
    for (const body of [[], { projects: [] }, { ...projects.body, version: 2 },
      { ...projects.body, scope: "admin" }, { ...version, projects: [project, project] },
      ...[{ id: token }, { title: "bearer " + token }, { waiting: false }, { updatedAt: -1 }, { running: null }]
        .map(change => ({ ...version, projects: [{ ...project, ...change }] }))]) {
      await serve({ body });
      assert.equal(errorCode(await call("list_projects")), "unsupported_build");
    }
    for (const change of [{ status: token }, { status: "/private/path" }, { state: "other" },
      { title: token }, { waiting: true }, { archived: "false" }, { project: undefined }, { id: token }]) {
      await serve(projects, { body: { ...version, threads: [thread, { ...thread, id: "other", ...change }] } });
      assert.equal(errorCode(await list()), "unsupported_build");
    }
    const n = (await trace()).length;
    await serve({ code: 302, headers: { Location: "/api/status/tokens" } });
    assert.equal(errorCode(await call("list_projects")), "backend_error");
    assert.equal((await trace()).length, n + 1);
    for (const bad of [{ text: CANARY }, { badEncoding: true }, { oversized: true, ...projects },
      { ...projects, headers: { "Content-Type": "text/html" } }]) {
      await serve(bad);
      assert.equal(errorCode(await call("list_projects")), "backend_error");
    }
    await serve({ body: { ...version, projects: Array(201).fill({}) } });
    assert.equal(errorCode(await call("list_projects")), "unsupported_build");
    await serve({ hang: true });
    assert.equal(errorCode(await call("list_projects")), "timeout");
  });
});

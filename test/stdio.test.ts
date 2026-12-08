/**
 * T15: integration over real stdio. Spawns the built entry point
 * (dist/src/index.js) with the SDK's standard StdioClientTransport and
 * calls both tools. Requires `npm run build` first (`npm test` does this).
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { FIXTURE_PRIVATE_MARKER } from "../src/fixtures.js";
import type { ListProjectsResult, ListThreadsResult } from "../src/types.js";
import {
  SNAPSHOT_ALLOWLIST,
  SNAPSHOT_OBSERVED_AT,
  removeTempFiles,
  syntheticSnapshot,
  writeTempFile,
} from "./helpers.js";

after(removeTempFiles);

const ENTRY = fileURLToPath(new URL("../src/index.js", import.meta.url));

async function withServer(args: string[], fn: (client: Client) => Promise<void>): Promise<void> {
  assert.ok(existsSync(ENTRY), `built entry missing at ${ENTRY}; run npm run build`);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [ENTRY, ...args],
    stderr: "pipe",
  });
  const client = new Client({ name: "backplane-mcp-stdio-test", version: "0.0.0" });
  await client.connect(transport);
  try {
    await fn(client);
  } finally {
    await client.close();
  }
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

test("stdio --demo: lists tools, projects and threads; answers running / waiting / ready", { timeout: 30_000 }, async () => {
  await withServer(["--demo"], async (client) => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ["list_projects", "list_threads"]);

    const projectsResult = await call(client, "list_projects", {});
    assert.notEqual(projectsResult.isError, true);
    const projects = projectsResult.structuredContent as ListProjectsResult;
    assert.equal(projects.source, "fixture");
    assert.equal(projects.synthetic, true);
    assert.deepEqual(
      projects.projects.map((p) => p.id),
      ["demo-alpha", "demo-beta"],
    );

    const threadsResult = await call(client, "list_threads", { project_id: "demo-alpha", limit: 50 });
    assert.notEqual(threadsResult.isError, true);
    const threads = threadsResult.structuredContent as ListThreadsResult;
    const statuses = new Set(threads.threads.map((t) => t.status));
    for (const s of ["running", "waiting_for_user", "ready_for_review", "failed", "idle", "unknown"]) {
      assert.ok(statuses.has(s as never), `missing status ${s}`);
    }
    const first = threadsResult.content[0];
    assert.ok(first && first.type === "text" && first.text.includes("ready_for_review"));

    // Paging over stdio.
    const page1 = (await call(client, "list_threads", { project_id: "demo-beta", limit: 50 }))
      .structuredContent as ListThreadsResult;
    assert.equal(page1.threads.length, 50);
    assert.ok(page1.next_cursor);
    const page2 = (await call(client, "list_threads", { project_id: "demo-beta", limit: 50, cursor: page1.next_cursor }))
      .structuredContent as ListThreadsResult;
    assert.equal(page2.threads.length, 5);
    assert.equal(page2.next_cursor, null);

    const denied = await call(client, "list_threads", { project_id: "demo-hidden" });
    const missing = await call(client, "list_threads", { project_id: "no-such-project" });
    assert.equal(denied.isError, true);
    assert.equal(JSON.stringify(denied), JSON.stringify(missing));

    const all = JSON.stringify([projectsResult, threadsResult, page1, page2, denied]);
    assert.ok(!all.includes(FIXTURE_PRIVATE_MARKER));
    assert.ok(!all.includes("hidden-01"));
  });
});

test("stdio --config --snapshot: serves a temp snapshot as a labelled, non-live export", { timeout: 30_000 }, async () => {
  const allow = await writeTempFile("allow.json", { allowedProjects: SNAPSHOT_ALLOWLIST });
  const snapshot = await writeTempFile("snapshot.json", syntheticSnapshot());

  await withServer(["--config", allow, "--snapshot", snapshot], async (client) => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ["list_projects", "list_threads"]);

    const projectsResult = await call(client, "list_projects", {});
    assert.notEqual(projectsResult.isError, true);
    const projects = projectsResult.structuredContent as ListProjectsResult;
    assert.equal(projects.source, "export");
    assert.equal(projects.synthetic, false);
    assert.equal(projects.as_of, SNAPSHOT_OBSERVED_AT);
    assert.deepEqual(
      projects.projects.map((p) => p.id),
      ["snap-led"],
    );

    const threadsResult = await call(client, "list_threads", { project_id: "snap-led" });
    assert.notEqual(threadsResult.isError, true);
    const threads = threadsResult.structuredContent as ListThreadsResult;
    assert.equal(threads.threads.find((t) => t.id === "led-01")?.status, "ready_for_review");
    const first = threadsResult.content[0];
    assert.ok(first && first.type === "text");
    assert.match(first.text, /SNAPSHOT, not live/);
    assert.ok(first.text.includes(`observed at ${SNAPSHOT_OBSERVED_AT}`));

    const unapproved = await call(client, "list_threads", { project_id: "snap-unapproved" });
    const missing = await call(client, "list_threads", { project_id: "no-such-project" });
    assert.equal(unapproved.isError, true);
    assert.equal(JSON.stringify(unapproved), JSON.stringify(missing));

    const all = JSON.stringify([projectsResult, threadsResult, unapproved]);
    assert.ok(!all.includes("unapproved-01"));
    assert.ok(!all.includes(dirname(snapshot)), "snapshot path never appears in output");
  });
});

test("stdio default mode: no backend, empty allowlist, nothing returned", { timeout: 30_000 }, async () => {
  await withServer([], async (client) => {
    const projectsResult = await call(client, "list_projects", {});
    const projects = projectsResult.structuredContent as ListProjectsResult;
    assert.equal(projects.source, "none");
    assert.equal(projects.synthetic, false);
    assert.equal(projects.as_of, null);
    assert.deepEqual(projects.projects, []);

    const threads = await call(client, "list_threads", { project_id: "demo-alpha" });
    assert.equal(threads.isError, true);
  });
});

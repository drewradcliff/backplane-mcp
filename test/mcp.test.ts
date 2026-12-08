/**
 * MCP-layer tests over the SDK's in-memory transport: registration surface,
 * structured + text output, and byte-identical denial.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { DEMO_ALLOWLIST, FixtureBackend } from "../src/fixtures.js";
import { ProjectAllowlist } from "../src/policy.js";
import { createServer, TOOL_NAMES } from "../src/server.js";
import type { ServiceDeps } from "../src/service.js";
import { CANARY, HOSTILE_ALLOWLIST, hostileBackend } from "./helpers.js";

async function connect(deps: ServiceDeps): Promise<Client> {
  const server = createServer(deps);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "backplane-mcp-test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

function text(result: CallToolResult): string {
  const first = result.content[0];
  assert.ok(first && first.type === "text");
  return first.text;
}

const demoDeps = (): ServiceDeps => ({
  backend: new FixtureBackend(),
  allowlist: new ProjectAllowlist(DEMO_ALLOWLIST),
});

test("exactly two read-only tools; no allowlist or passthrough arguments", async () => {
  const client = await connect(demoDeps());
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [...TOOL_NAMES].sort());
    for (const tool of tools) {
      assert.equal(tool.annotations?.readOnlyHint, true);
      assert.equal(tool.annotations?.destructiveHint, false);
      assert.equal(tool.annotations?.openWorldHint, false);
      assert.ok(tool.outputSchema, `${tool.name} declares an output schema`);
    }
    const props = (name: string) => Object.keys(tools.find((t) => t.name === name)?.inputSchema.properties ?? {}).sort();
    assert.deepEqual(props("list_projects"), ["cursor", "limit"]);
    assert.deepEqual(props("list_threads"), ["cursor", "limit", "project_id"]);
  } finally {
    await client.close();
  }
});

test("no resources or prompts are offered", async () => {
  const client = await connect(demoDeps());
  try {
    const caps = client.getServerCapabilities();
    assert.ok(caps?.tools);
    assert.equal(caps?.resources, undefined);
    assert.equal(caps?.prompts, undefined);
  } finally {
    await client.close();
  }
});

test("results carry structured content and a text rendering of the same data", async () => {
  const client = await connect(demoDeps());
  try {
    const result = await call(client, "list_threads", { project_id: "demo-alpha", limit: 50 });
    assert.notEqual(result.isError, true);
    const structured = result.structuredContent as { source: string; synthetic: boolean; threads: unknown[] };
    assert.equal(structured.source, "fixture");
    assert.equal(structured.synthetic, true);
    assert.equal(structured.threads.length, 13);
    const body = text(result);
    assert.match(body, /SYNTHETIC/);
    assert.match(body, /idle is not completion/);
    const json = body.slice(body.indexOf("\n{"));
    assert.deepEqual(JSON.parse(json), structured);
  } finally {
    await client.close();
  }
});

test("T2 over MCP: denied and nonexistent projects give byte-identical results", async () => {
  const client = await connect(demoDeps());
  try {
    const denied = await call(client, "list_threads", { project_id: "demo-hidden" });
    const missing = await call(client, "list_threads", { project_id: "no-such-project" });
    assert.equal(denied.isError, true);
    assert.equal(denied.structuredContent, undefined);
    assert.equal(JSON.stringify(denied), JSON.stringify(missing));
    assert.deepEqual(JSON.parse(text(denied)), { error: { code: "not_found", message: "Project not found." } });
  } finally {
    await client.close();
  }
});

test("extra tool arguments cannot widen the allowlist", async () => {
  const client = await connect(demoDeps());
  try {
    // Depending on SDK input strictness this is either a tool error or a rejected call;
    // either way no hidden data may come back.
    let output = "";
    try {
      const result = await call(client, "list_threads", {
        project_id: "demo-hidden",
        allowlist: ["demo-hidden"],
        allowedProjects: ["demo-hidden"],
      });
      assert.equal(result.isError, true);
      output = JSON.stringify(result);
    } catch (err) {
      output = String(err);
    }
    assert.ok(!output.includes("hidden-01"));
  } finally {
    await client.close();
  }
});

test("T4 over MCP: hostile backend extras never reach the client", async () => {
  const client = await connect({ backend: hostileBackend(), allowlist: new ProjectAllowlist(HOSTILE_ALLOWLIST) });
  try {
    const outputs = [
      await call(client, "list_projects", {}),
      await call(client, "list_threads", { project_id: "p-allowed" }),
      await call(client, "list_threads", { project_id: "p-denied" }),
    ];
    assert.ok(!JSON.stringify(outputs).includes(CANARY));
  } finally {
    await client.close();
  }
});

test("unknown tools are not callable", async () => {
  const client = await connect(demoDeps());
  try {
    let rejected = false;
    try {
      const result = await call(client, "get_thread_result", { project_id: "demo-alpha", thread_id: "alpha-03" });
      rejected = result.isError === true;
    } catch {
      rejected = true;
    }
    assert.ok(rejected);
  } finally {
    await client.close();
  }
});

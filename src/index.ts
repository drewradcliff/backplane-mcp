#!/usr/bin/env node
/**
 * Entry point: local stdio only. stdout carries MCP protocol messages, so
 * diagnostics go to stderr. No network listener is opened.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { NullBackend } from "./backend.js";
import { ConfigError, loadConfig } from "./config.js";
import { FixtureBackend } from "./fixtures.js";
import { ProjectAllowlist } from "./policy.js";
import { createServer } from "./server.js";

async function main(): Promise<void> {
  const config = await loadConfig(process.argv.slice(2));
  const backend = config.demo ? new FixtureBackend() : new NullBackend();
  const allowlist = new ProjectAllowlist(config.allowedProjects);

  process.stderr.write(
    config.demo
      ? `backplane-mcp: demo mode, synthetic fixtures only; ${allowlist.size} project(s) allowlisted.\n`
      : "backplane-mcp: no backend configured (status-only milestone); responses will be empty. Use --demo for synthetic data.\n",
  );

  const server = createServer({ backend, allowlist });
  await server.connect(new StdioServerTransport());
}

main().catch((err: unknown) => {
  process.stderr.write(`backplane-mcp: ${err instanceof ConfigError ? err.message : "startup failed"}\n`);
  process.exit(1);
});

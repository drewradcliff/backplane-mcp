#!/usr/bin/env node
/**
 * Entry point: local stdio only. stdout carries MCP protocol messages, so
 * diagnostics go to stderr. No network listener is opened.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { NullBackend, type StatusBackend } from "./backend.js";
import { ConfigError, loadConfig } from "./config.js";
import { FixtureBackend } from "./fixtures.js";
import { LiveBackend } from "./live.js";
import { ProjectAllowlist } from "./policy.js";
import { createServer } from "./server.js";
import { SnapshotBackend, SnapshotError } from "./snapshot.js";

async function main(): Promise<void> {
  const config = await loadConfig(process.argv.slice(2));
  const allowlist = new ProjectAllowlist(config.allowedProjects);

  let backend: StatusBackend;
  let banner: string;
  if (config.live) {
    backend = await LiveBackend.load(process.env);
    banner = `live mode, scoped status only, ${allowlist.size} project(s) allowlisted.`;
  } else if (config.snapshotPath !== null) {
    const snapshot = await SnapshotBackend.load(config.snapshotPath);
    const present = snapshot.projectIds.filter((id) => allowlist.has(id)).length;
    backend = snapshot;
    banner =
      `snapshot mode, owner-exported status SNAPSHOT observed at ${snapshot.observedAt} (not live; ` +
      `loaded once at launch, restart to reload); ${present} of ${allowlist.size} allowlisted project(s) present in snapshot.`;
  } else if (config.demo) {
    backend = new FixtureBackend();
    banner = `demo mode, synthetic fixtures only; ${allowlist.size} project(s) allowlisted.`;
  } else {
    backend = new NullBackend();
    banner = "no backend configured (status-only milestone); responses will be empty. Use --demo for synthetic data.";
  }
  process.stderr.write(`backplane-mcp: ${banner}\n`);

  const server = createServer({ backend, allowlist });
  await server.connect(new StdioServerTransport());
}

main().catch((err: unknown) => {
  const message = err instanceof ConfigError || err instanceof SnapshotError ? err.message : "startup failed";
  process.stderr.write(`backplane-mcp: ${message}\n`);
  process.exit(1);
});

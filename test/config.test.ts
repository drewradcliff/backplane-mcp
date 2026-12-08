import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigError, loadConfig, parseArgs, parseConfigText } from "../src/config.js";
import { DEMO_ALLOWLIST } from "../src/fixtures.js";

test("default: no demo, empty allowlist", async () => {
  assert.deepEqual(await loadConfig([]), { demo: false, allowedProjects: [] });
});

test("--demo enables fixtures with the demo allowlist only", async () => {
  const config = await loadConfig(["--demo"]);
  assert.equal(config.demo, true);
  assert.deepEqual(config.allowedProjects, [...DEMO_ALLOWLIST]);
  assert.ok(!config.allowedProjects.includes("demo-hidden"));
});

test("unknown arguments are rejected without echoing their value", () => {
  const secret = "hub-token-should-not-echo";
  assert.throws(
    () => parseArgs(["--token", secret]),
    (err: unknown) => err instanceof ConfigError && !err.message.includes(secret),
  );
  assert.throws(() => parseArgs([secret]), (err: unknown) => err instanceof ConfigError && !err.message.includes(secret));
  assert.throws(() => parseArgs(["--config"]), ConfigError);
  assert.throws(() => parseArgs(["--config", "--demo"]), ConfigError);
});

test("config file text: strict shape, bounded", () => {
  assert.deepEqual(parseConfigText('{"allowedProjects": ["a", "b"]}'), ["a", "b"]);
  assert.deepEqual(parseConfigText('{"allowedProjects": []}'), []);
  assert.throws(() => parseConfigText("not json"), ConfigError);
  assert.throws(() => parseConfigText('{"allowedProjects": "a"}'), ConfigError);
  assert.throws(() => parseConfigText('{"allowedProjects": [], "token": "x"}'), ConfigError);
  assert.throws(() => parseConfigText(JSON.stringify({ allowedProjects: Array(201).fill("p") })), ConfigError);
  const secret = "secret-in-config-file";
  assert.throws(
    () => parseConfigText(JSON.stringify({ allowedProjects: [], [secret]: 1 })),
    (err: unknown) => err instanceof ConfigError && !err.message.includes(secret),
  );
});

test("unreadable config path gives a generic error", async () => {
  await assert.rejects(loadConfig(["--config", "/nonexistent/backplane-mcp-test.json"]), (err: unknown) => {
    return err instanceof ConfigError && !err.message.includes("nonexistent");
  });
});

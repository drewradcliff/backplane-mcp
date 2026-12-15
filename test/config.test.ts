import assert from "node:assert/strict";
import { resolve } from "node:path";
import { after, test } from "node:test";
import { ConfigError, loadConfig, parseArgs, parseConfigText } from "../src/config.js";
import { DEMO_ALLOWLIST } from "../src/fixtures.js";
import { removeTempFiles, writeTempFile } from "./helpers.js";

after(removeTempFiles);

test("default: no demo, empty allowlist, no snapshot", async () => {
  assert.deepEqual(await loadConfig([]), { demo: false, live: false, allowedProjects: [], snapshotPath: null });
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

test("--snapshot requires an explicit --config and excludes --demo, without echoing paths", () => {
  const secret = "/private/snapshot-path-should-not-echo.json";
  const rejects = (argv: string[]) =>
    assert.throws(
      () => parseArgs(argv),
      (err: unknown) => err instanceof ConfigError && !err.message.includes(secret),
      argv.join(" "),
    );
  rejects(["--snapshot", secret]);
  rejects(["--snapshot", secret, "--demo", "--config", "allow.json"]);
  rejects(["--demo", "--config", "allow.json", "--snapshot", secret]);
  rejects(["--config", "allow.json", "--snapshot", secret, "--snapshot", secret]);
  rejects(["--config", "allow.json", "--snapshot"]);
  rejects(["--config", "allow.json", "--snapshot", "--demo"]);
});

test("--snapshot with --config resolves relative and absolute paths", async () => {
  assert.equal(parseArgs(["--config", "a.json", "--snapshot", "rel/snap.json"]).snapshotPath, resolve("rel/snap.json"));
  assert.equal(parseArgs(["--snapshot", "/abs/snap.json", "--config", "a.json"]).snapshotPath, "/abs/snap.json");
  const allow = await writeTempFile("allow.json", { allowedProjects: ["snap-led"] });
  assert.deepEqual(await loadConfig(["--config", allow, "--snapshot", "snap.json"]), {
    demo: false,
    live: false,
    allowedProjects: ["snap-led"],
    snapshotPath: resolve("snap.json"),
  });
  // Without --snapshot the default and demo behaviour is unchanged.
  assert.equal((await loadConfig(["--config", allow])).snapshotPath, null);
});

test("unreadable config path gives a generic error", async () => {
  await assert.rejects(loadConfig(["--config", "/nonexistent/backplane-mcp-test.json"]), (err: unknown) => {
    return err instanceof ConfigError && !err.message.includes("nonexistent");
  });
});

/**
 * Server-side configuration. The allowlist is empty unless --demo is given
 * (synthetic fixture projects only) or a config file names projects.
 * --snapshot (PLAN.md Path C) requires an explicit --config allowlist and
 * cannot be combined with --demo.
 * Error messages never echo argument values or file contents.
 */
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { DEMO_ALLOWLIST } from "./fixtures.js";
import { LIMITS } from "./policy.js";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export type ServerConfig = {
  /** Serve synthetic fixtures. Without it there is no backend and no data. */
  demo: boolean;
  allowedProjects: readonly string[];
  /** Absolute path of an owner-selected status snapshot file, or null. */
  snapshotPath: string | null;
};

export const USAGE =
  "usage: backplane-mcp [--demo] [--config <path-to-json>] | --config <path-to-json> --snapshot <path-to-json>";

const MAX_CONFIG_BYTES = 64 * 1024;

const ConfigFileSchema = z.strictObject({
  allowedProjects: z.array(z.string().min(1).max(LIMITS.maxIdLength)).max(LIMITS.maxAllowlistSize),
});

export function parseArgs(argv: readonly string[]): {
  demo: boolean;
  configPath: string | null;
  snapshotPath: string | null;
} {
  let demo = false;
  let configPath: string | null = null;
  let snapshotPath: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--demo") {
      demo = true;
    } else if (arg === "--config") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new ConfigError(`--config needs a path. ${USAGE}`);
      configPath = value;
      i++;
    } else if (arg === "--snapshot") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new ConfigError(`--snapshot needs a path. ${USAGE}`);
      if (snapshotPath !== null) throw new ConfigError(`--snapshot may be given only once. ${USAGE}`);
      snapshotPath = resolve(value);
      i++;
    } else {
      throw new ConfigError(`Unsupported argument. ${USAGE}`);
    }
  }
  if (snapshotPath !== null && demo) throw new ConfigError(`--snapshot and --demo cannot be combined. ${USAGE}`);
  if (snapshotPath !== null && configPath === null) {
    throw new ConfigError(`--snapshot requires an explicit --config allowlist. ${USAGE}`);
  }
  return { demo, configPath, snapshotPath };
}

export function parseConfigText(text: string): string[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ConfigError('Config file is not valid JSON. Expected {"allowedProjects": ["<project-id>", ...]}.');
  }
  const parsed = ConfigFileSchema.safeParse(json);
  if (!parsed.success) {
    throw new ConfigError(
      `Config file must be exactly {"allowedProjects": [...]} with at most ${LIMITS.maxAllowlistSize} ids.`,
    );
  }
  return parsed.data.allowedProjects;
}

export async function loadConfig(argv: readonly string[]): Promise<ServerConfig> {
  const { demo, configPath, snapshotPath } = parseArgs(argv);
  if (configPath === null) {
    return { demo, allowedProjects: demo ? [...DEMO_ALLOWLIST] : [], snapshotPath: null };
  }
  let text: string;
  try {
    const info = await stat(configPath);
    if (!info.isFile() || info.size > MAX_CONFIG_BYTES) throw new ConfigError("Config path is not a small regular file.");
    text = await readFile(configPath, "utf8");
  } catch (err) {
    if (err instanceof ConfigError) throw err;
    throw new ConfigError("Config file could not be read.");
  }
  return { demo, allowedProjects: parseConfigText(text), snapshotPath };
}

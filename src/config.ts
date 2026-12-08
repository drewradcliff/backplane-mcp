/**
 * Server-side configuration. The allowlist is empty unless --demo is given
 * (synthetic fixture projects only) or a config file names projects.
 * Error messages never echo argument values or file contents.
 */
import { readFile, stat } from "node:fs/promises";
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
};

export const USAGE = "usage: backplane-mcp [--demo] [--config <path-to-json>]";

const MAX_CONFIG_BYTES = 64 * 1024;

const ConfigFileSchema = z.strictObject({
  allowedProjects: z.array(z.string().min(1).max(LIMITS.maxIdLength)).max(LIMITS.maxAllowlistSize),
});

export function parseArgs(argv: readonly string[]): { demo: boolean; configPath: string | null } {
  let demo = false;
  let configPath: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--demo") {
      demo = true;
    } else if (arg === "--config") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new ConfigError(`--config needs a path. ${USAGE}`);
      configPath = value;
      i++;
    } else {
      throw new ConfigError(`Unsupported argument. ${USAGE}`);
    }
  }
  return { demo, configPath };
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
  const { demo, configPath } = parseArgs(argv);
  if (configPath === null) {
    return { demo, allowedProjects: demo ? [...DEMO_ALLOWLIST] : [] };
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
  return { demo, allowedProjects: parseConfigText(text) };
}

/** Zod shapes for MCP tool input and output. */
import { z } from "zod";
import { LIMITS } from "./policy.js";
import { STATUS_SOURCES, THREAD_STATUSES } from "./types.js";

const cursor = z
  .string()
  .min(1)
  .max(LIMITS.maxCursorLength)
  .optional()
  .describe("Opaque next_cursor from a previous call to the same tool (and, for list_threads, the same project_id).");

const limit = z
  .number()
  .int()
  .min(1)
  .max(LIMITS.maxPageSize)
  .optional()
  .describe(`Page size, 1-${LIMITS.maxPageSize}. Default ${LIMITS.defaultPageSize}.`);

export const listProjectsInputShape = { cursor, limit };

export const listThreadsInputShape = {
  project_id: z.string().min(1).max(LIMITS.maxIdLength).describe("Project id returned by list_projects."),
  cursor,
  limit,
};

const sourceShape = {
  source: z
    .enum(STATUS_SOURCES)
    .describe("Where the data came from. 'native' is live scoped status; 'fixture' is synthetic demo data; 'export' is an owner-exported snapshot, not live."),
  synthetic: z.boolean().describe("True if the data is synthetic and describes no real project."),
  as_of: z.string().nullable().describe("When the backend data was captured (ISO 8601)."),
  baseline: z.string().describe("Upstream baseline the data shapes follow."),
};

const nullableString = z.string().nullable();
const nullableCount = z.number().int().min(0).nullable();

export const listProjectsOutputShape = {
  ...sourceShape,
  projects: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      thread_count: nullableCount,
      running: z.number().int().nonnegative().optional().describe("Running threads reported by the live hub."),
      open_asks: nullableCount,
      updated_at: nullableString,
    }),
  ),
  next_cursor: nullableString,
};

export const listThreadsOutputShape = {
  ...sourceShape,
  project_id: z.string(),
  threads: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      status: z.enum(THREAD_STATUSES),
      status_reason: z.string(),
      raw_status: nullableString,
      raw_state: nullableString,
      open_asks: nullableCount,
      updated_at: nullableString,
      parent_id: nullableString,
    }),
  ),
  next_cursor: nullableString,
};

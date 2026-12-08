# Backplane MCP

A provider-neutral MCP server that gives **external** assistants scoped, read-only access to Backplane project and thread status. This is for BackplaneWorks' hardware workspace, not other products with the same name.

**Status:** First milestone. This is a status-only, local stdio server that serves **synthetic fixture data only**. It has no live backend, credentials or deployment. See the [engineering plan](PLAN.md) and the [public source references](SOURCES.md).

## What it does

Two read-only tools, over stdio only:

| Tool | Input | Output |
| --- | --- | --- |
| `list_projects` | `cursor?`, `limit?` (1–50, default 20) | `projects[{id, title, thread_count, open_asks, updated_at}]`, `next_cursor` |
| `list_threads` | `project_id`, `cursor?`, `limit?` (1–50, default 20) | `project_id`, `threads[{id, title, status, status_reason, raw_status, raw_state, open_asks, updated_at, parent_id}]`, `next_cursor` |

Every successful response also carries `source`, `synthetic`, `as_of` and `baseline`, so a client can see where the status came from and how fresh it is. Results come back as MCP `structuredContent` (with a declared `outputSchema`) and as a text block for clients that only read text. The text block is a short summary followed by the same JSON.

**Normalized `status`** (PLAN.md §4; when both are present, `status` wins over `state`, and both raw values are always returned):

| `status` | From |
| --- | --- |
| `running` | `status: active`, or `state: working` |
| `waiting_for_user` | `status: waiting`, `state: asking`, or `open_asks > 0` (unless the thread failed) |
| `blocked` / `stalled` / `failed` | The same-named `status`, or `state: failed` |
| `ready_for_review` | `status: finished` only |
| `settled` | `status: settled` |
| `idle` | `status: inactive`, or `state: idle` with no `status` |
| `unknown` | Anything else, including undocumented values |

`idle` is never treated as completion. Only `ready_for_review` means a run finished.

**Errors** are tool results with `isError: true` and a JSON text body `{"error": {"code", "message"}}`. They never include backend detail. The codes are `not_found`, `invalid_cursor`, `backend_error`, `hub_unreachable`, `timeout` and `unsupported_build`. A denied project and a nonexistent project return byte-identical `not_found` results.

## Security properties

- **Allowlist is server-side and empty by default.** It never comes from tool arguments. Without `--demo` or `--config`, nothing is listed.
- **Checks run on every request.** `list_threads` checks the allowlist before any backend call, so a denied project never reaches the backend. It then confirms the project exists and re-checks that each returned thread's `project` matches exactly. Records with no `project` field are dropped. Archived threads, duplicates and malformed records are also dropped. `parent_id` is only shown when the parent is a visible thread in the same project.
- **Output is projected field by field.** Backend records are never spread or copied, so extra fields such as `root`, `origin`, `preview`, marks, and tool data are not returned. A live adapter would still need to keep secrets out of the permitted fields.
- **Everything is bounded.** Titles are capped at 200 characters and raw values at 64. Control, zero-width and bidi characters are stripped. Ids must match `[A-Za-z0-9][A-Za-z0-9._:-]*` and be at most 128 characters. Cursors are capped at 512 characters. Pages hold at most 50 items.
- **Cursors are scoped and stable.** Each cursor is opaque and bound to its tool and, for `list_threads`, its project. A cursor used anywhere else is rejected as `invalid_cursor`. Paging is keyset by `id`, so adding or removing items between pages causes no duplicates and drops nothing that existed throughout. Cursors grant nothing, because the allowlist is checked first.
- **Titles are data, not instructions.** They are returned verbatim, after sanitizing, in bounded fields.

## Explicit limits of this milestone

None of the following exists in this milestone:

- Live Backplane backend, pairing, hub connection or credentials
- Transcripts or result text (`get_thread_result` is deferred)
- HTTP or WebSocket listener, webhooks or remote transport
- Arbitrary RPC passthrough, shell tool, agent launches or `ask.answer`
- Hosting or publishing
- Changes to Backplane or MCP client configuration

The fixture data is hand-written and synthetic, loosely following the documented v0.16.5 `data/1` shapes. It does not describe any real project.

## Requirements

Node.js 22 or later, and npm.

## Install, build, test

```sh
npm ci           # installs the versions pinned in package-lock.json
npm run build    # tsc -> dist/
npm test         # builds, then runs node --test on dist/test/*.test.js
```

The tests use Node's built-in `node:test`, with no extra test framework:

- `test/status.test.ts`: status mapping (T6), with no false completion from `idle`.
- `test/service.test.ts`: allowlist and existence (T1–T3), canary leak checks against a deliberately hostile adapter (T4), prompt-injection titles (T14), bounds, cursor round trip, scope and stability (T8), and backend error hygiene.
- `test/config.test.ts`: default empty allowlist, demo allowlist, strict config parsing, and no echo of argument values.
- `test/mcp.test.ts`: the SDK `Client` over `InMemoryTransport`. It checks for exactly two read-only tools, that no resources or prompts are offered, that structured and text output agree, and that denial is byte-identical.
- `test/stdio.test.ts` (T15): the SDK `StdioClientTransport` spawns the built `dist/src/index.js` and calls both tools, in demo mode and in default mode.

## Running

```sh
node dist/src/index.js --demo                       # synthetic fixtures; allowlist = demo-alpha, demo-beta
node dist/src/index.js                              # no backend, empty allowlist: returns nothing
node dist/src/index.js --demo --config ./allow.json # fixtures with your own allowlist
```

`--config` takes a JSON file of exactly `{"allowedProjects": ["<project-id>", ...]}` (at most 200 ids). In demo mode the fixture projects are `demo-alpha`, `demo-beta` and `demo-hidden`. `demo-hidden` is deliberately left off the demo allowlist.

The server writes MCP messages to stdout and a single startup line to stderr. It opens no network ports.

### Trying it in a generic MCP client without touching real settings

Any MCP client that can launch a stdio server can use the command below. Point it at a **throwaway** config file instead of your normal client settings, and do not add this server to your Backplane or assistant configuration. Use an absolute path:

```json
{
  "mcpServers": {
    "backplane-mcp-demo": {
      "command": "node",
      "args": ["/absolute/path/to/backplane-mcp/dist/src/index.js", "--demo"]
    }
  }
}
```

For example, a client that accepts a per-session config file, such as `claude --strict-mcp-config --mcp-config ./throwaway-mcp.json`, uses it for that session only. The MCP Inspector (`npx @modelcontextprotocol/inspector node dist/src/index.js --demo`) also works, but it downloads a package. The stdio integration test is itself a minimal standard client.

Questions to try: "Which demo threads are running?", "What is waiting for me?" and "What is ready to review?"

## Code layout and the future seam

```
src/types.ts     public output types, status and source enums
src/backend.ts   StatusBackend interface (the seam), RawProject/RawThread, BackendError, NullBackend
src/fixtures.ts  FixtureBackend: synthetic data, --demo only
src/status.ts    status normalization
src/policy.ts    allowlist, limits, sanitizing, field-by-field projection
src/cursor.ts    scoped keyset cursors
src/service.ts   tool logic, independent of MCP
src/schemas.ts   Zod input/output shapes
src/server.ts    MCP registration (exactly two tools)
src/config.ts    CLI flags and config file
src/index.ts     stdio entry point
```

A future backend (PLAN.md Path B, native scoped read, or Path C, deliberate export) implements `StatusBackend` from `src/backend.ts` and reports its own `source` and `as_of`. The policy layer treats its output as untrusted, exactly as it treats the fixtures. Adding one needs owner approval under PLAN.md §6–§7 and is out of scope here.

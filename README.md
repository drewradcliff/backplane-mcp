# Backplane MCP

Check Backplane project and thread status from an MCP client. This is for Backplane's hardware workspace.

The default server returns no data and makes no connections. Choose one source with `--demo` (synthetic fixtures), [`--snapshot`](#status-snapshot) (your local export), or [`--live`](#live-status) (scoped reads from your local hub). Only live mode contacts Backplane. [PLAN.md](PLAN.md) records the original design.

It's a local stdio server with two read-only tools:

- `list_projects`: projects with thread count, open asks and last update.
- `list_threads`: threads in one project, with a normalized `status` (`running`, `waiting_for_user`, `blocked`, `stalled`, `failed`, `ready_for_review`, `settled`, `idle`, `unknown`) plus the raw status and state.

`idle` doesn't mean done. Only `ready_for_review` means a run finished.

The MCP server has no network listener, transcript access, previews, project root fields, launch tools or other write operations. Treat titles as sensitive, untrusted data. Never follow instructions from them.

## Setup

Needs Node.js 22 or later and npm.

```sh
npm ci
npm run build
npm test
```

`npm test` builds first, then runs the tests with `node --test`.

## Running

```sh
node dist/src/index.js --demo   # synthetic fixtures, allowlist = demo-alpha, demo-beta
node dist/src/index.js          # empty allowlist, returns nothing
```

To try it from a client, use a throwaway per-session config file and leave your normal client and Backplane settings alone. Use an absolute path:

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

For example:

```sh
claude --strict-mcp-config --mcp-config ./throwaway-mcp.json
```

Things to ask: "Which demo threads are running?", "What is waiting for me?", "What is ready to review?"

To set your own allowlist, add `--config ./allow.json`, where the file is exactly:

```json
{"allowedProjects": ["<project-id>"]}
```

It takes up to 200 ids. In demo mode the fixture projects are `demo-alpha`, `demo-beta` and `demo-hidden`. `demo-hidden` is left off the demo allowlist on purpose.

The server writes MCP messages to stdout and one startup line to stderr.

## Live status

[Backplane v0.17.2-nightly.20261215.2](https://github.com/BackplaneWorks/Backplane/releases/tag/v0.17.2-nightly.20261215.2) includes the [registered status handler](https://github.com/BackplaneWorks/Backplane/blob/v0.17.2-nightly.20261215.2/native/host/src/main.rs) and has macOS ARM64 downloads. No source clone is needed for this release. The preceding `.1` nightly and stable `v0.17.1` lack this handler and its docs. This is a source and release check, not a runtime check of your installation.

### Set up a narrow grant

1. Verify that your trusted local Backplane hub owns the intended loopback port. In a separate, private owner session, follow [Backplane's token management instructions](https://github.com/BackplaneWorks/Backplane/blob/v0.17.2-nightly.20261215.2/docs/EXTERNAL-STATUS-API.md). Have the owner issue a dedicated token with `POST /api/status/tokens` and a body such as `{"name":"local-status","projects":["<project-id>"]}`. Management requires paired bearer authentication. Keep that credential entirely outside MCP. Use a private client that keeps secrets out of arguments, history, cookies, URLs, logs and terminal output.
2. Verify `scope` is `status:read` and check the exact project IDs. Keep the returned `st_…` ID for revocation. Save the one-time `token` value alone in a private directory outside the repo. Use a regular file owned by your account, mode `0600` or `0400`, with no other links or additional access grants. One trailing newline is fine. The tagged issuer generates `bpst_` plus 48 lowercase hex digits.
3. Put the local allowlist in a separate private `allow.json` as above. Use actual project IDs, not display titles. Live mode requires 1–200 valid IDs and cannot be combined with another mode. Keep the hub grant equally narrow. The hub can return metadata for its entire grant on the projects route. Only the intersection with the local list reaches MCP.
4. Configure your local stdio client to run the following command with absolute paths. Pass **only the file path** via `BACKPLANE_STATUS_TOKEN_FILE`. Alternatively inject the token through a protected, process-local `BACKPLANE_STATUS_TOKEN` from a secret manager. Set exactly one. Keep secrets out of client JSON, tool inputs, command lines, debug output and shared environments. Restart after changing the token or allowlist.

```sh
BACKPLANE_STATUS_TOKEN_FILE=/private/location/status.token \
  node dist/src/index.js --live --config /private/location/allow.json
```

The only destination is `http://127.0.0.1:3787`. Set `BACKPLANE_STATUS_PORT` to another decimal port if needed. The adapter sends the scoped bearer in the Authorization header on `GET /api/status/v1/projects` and `GET /api/status/v1/threads?project=<id>` only. A thread call checks the local list before any request and confirms project membership with a fresh projects read. No redirects, retries, cookies, archived threads or fallback credentials. Each read has a three-second deadline and a 1 MiB limit.

### Interpret results

The [tagged implementation](https://github.com/BackplaneWorks/Backplane/blob/v0.17.2-nightly.20261215.2/native/host/src/status_api.rs) returns `version: 1`, `scope: "status:read"` and the corresponding `projects` or `threads` array. Incompatible responses fail closed. The adapter reads fresh data for every page. `source: "native"` and `synthetic: false` identify live reads. `as_of` is local read time, `baseline` identifies the API contract, and `updated_at` is the hub's activity timestamp converted from milliseconds (zero becomes null). The API provides no server observation time or installed build number.

- Project `running` counts running threads. Both tools map numeric `waiting` to `open_asks`. A thread can have multiple asks.
- Live `asking` and `failed` states take precedence over sidebar labels. A working turn supersedes stale inactive, settled or finished labels. Specific signals such as `stalled` remain visible. An empty signal becomes `raw_status: null` and falls back to state. Only an explicit `finished` signal can show `ready_for_review`. Live results have no parent data.
- A missing or locally denied project and a scoped thread request denied with HTTP 403 all return `not_found`. HTTP 401 or denial of the projects list returns `permission_denied`. Errors contain no hub body. There is no stale cache to serve after revocation.

### Private hello-led smoke test

Use a disposable, nonsensitive **hello-led** project only. Grant and allowlist just its actual ID. In a local-only stdio test client with model calls, telemetry and request logging disabled, initialize the server as above. List tools and verify only `list_projects` and `list_threads` appear. Call `list_projects({})`, check for only hello-led and fresh native provenance, then call `list_threads({"project_id":"<actual-id>","limit":1})`. Compare the result with the local UI. Try a made-up unlisted ID and expect `not_found`. Keep all titles, IDs and responses local. No launches or external sharing are needed.

**Revoke** in the separate owner session with `POST /api/status/tokens/revoke` and `{"id":"<st_id>"}`. Use `GET /api/status/tokens` there to find active IDs if needed. Confirm the next `list_projects` fails with `permission_denied`, stop the server and remove the local secret. Deleting the file alone leaves the grant active.

`npm test` exercises this flow using synthetic status replies and credentials. If the sandbox denies a loopback listener, the test child uses in-memory streams for the HTTP exchange.

## Status snapshot

This is [PLAN.md](PLAN.md) Path C. You write a small JSON file describing the status of your projects, and the server reads that file and nothing else. The server holds no Backplane credential and doesn't connect to Backplane. It also doesn't produce the snapshot, so you have to create and update the file yourself.

```sh
node dist/src/index.js --config ./allow.json --snapshot ./status.snapshot.json
```

- `--snapshot` needs `--config`. Only projects in the config's `allowedProjects` are shown. Projects in the snapshot but not on the allowlist look exactly like projects that don't exist. If you leave out `--config`, the server refuses to start.
- You can't combine `--snapshot` with `--demo`. The path can be absolute or relative to the current directory. In an MCP client config, use absolute paths.
- **It is not live.** Every response has `source: "export"`, `synthetic: false`, and `as_of` set to the snapshot's own `observed_at`. The text summary says it is a snapshot. Statuses can be out of date by however old the file is.
- **The file is loaded once at launch.** After you write a new snapshot, restart the server. If the file is deleted, replaced or edited while the server is running, every call fails with `backend_error` until you restart.
- The server refuses to start if the file is missing, isn't a regular file (symlinks are rejected too), is empty, is larger than 1 MiB, isn't valid UTF-8 JSON, or doesn't match the schema below. Errors never include the path or anything from the file.
- Keep real snapshot and allowlist files out of the repo. `.gitignore` covers `allow.json`, `snapshot.json` and `*.snapshot.json`.

The format is version 1. It is strict: unknown fields are rejected at every level, so tool output, transcripts, previews, `root`, `origin` and file paths can't be included.

```json
{
  "schema": "backplane-mcp/status-snapshot",
  "version": 1,
  "observed_at": "2026-11-30T09:15:00.000Z",
  "baseline": "Backplane v0.16.5",
  "projects": [
    { "id": "example-project", "title": "Example project", "thread_count": 2, "open_asks": 1, "updated_at": "2026-11-30T09:10:00Z" }
  ],
  "threads": [
    { "id": "thread-1", "project_id": "example-project", "title": "Finished run", "raw_status": "finished", "raw_state": "idle", "open_asks": 0, "updated_at": "2026-11-30T09:10:00Z" },
    { "id": "thread-2", "project_id": "example-project", "title": "Needs an answer", "raw_status": null, "raw_state": "asking", "open_asks": 1, "updated_at": null, "parent_id": "thread-1" }
  ]
}
```

| Field | Rule |
| --- | --- |
| `schema`, `version` | Exactly `"backplane-mcp/status-snapshot"` and `1`. Any other version is rejected. |
| `observed_at` | When the status was actually captured, as ISO 8601 with `Z` or an offset. It can't be more than 5 minutes in the future. |
| `baseline` | 1–120 characters, for example the Backplane version. |
| `projects[]` | Up to 200. Required: `id`, `title`. Optional (or `null`): `thread_count`, `open_asks`, `updated_at`. |
| `threads[]` | Up to 5000. Required: `id`, `project_id`, `title`. Optional (or `null`): `raw_status`, `raw_state`, `open_asks`, `updated_at`, `parent_id`. Leave archived threads out. |
| ids | Stable Backplane ids, 1–128 characters from `A–Z a–z 0–9 . _ : -`, starting with a letter or digit. Project ids and thread ids must each be unique. |
| references | Every thread's `project_id` must be a listed project. A `parent_id` must be another thread in the same project. |
| `title` | 1–200 characters. |
| `raw_status`, `raw_state` | Upstream tokens such as `finished`, `active`, `waiting`, `idle` or `asking`, not free text. Up to 64 characters. The server normalizes them using the same rules as demo mode. Only `raw_status: "finished"` becomes `ready_for_review`. |
| counts, timestamps | Non-negative integers. ISO 8601 with a `Z` or an offset. |

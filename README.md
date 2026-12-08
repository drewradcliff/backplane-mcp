# Backplane MCP

Check Backplane project and thread status from an MCP client. This is for Backplane's hardware workspace.

It serves either fake data (`--demo`) or a status snapshot file you export yourself (`--snapshot`, see [Status snapshot](#status-snapshot)). Without either, the server returns nothing. It never connects to Backplane. See [PLAN.md](PLAN.md) for the design and [Backplane references](PLAN.md#references).

It's a local stdio server with two read-only tools:

- `list_projects`: projects with thread count, open asks and last update.
- `list_threads`: threads in one project, with a normalized `status` (`running`, `waiting_for_user`, `blocked`, `stalled`, `failed`, `ready_for_review`, `settled`, `idle`, `unknown`) plus the raw status and state.

`idle` doesn't mean done. Only `ready_for_review` means a run finished.

Not implemented: live sync with Backplane, transcripts, agent launches, and HTTP, WebSocket or any other remote transport.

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

The server writes MCP messages to stdout and one startup line to stderr. It opens no network ports.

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

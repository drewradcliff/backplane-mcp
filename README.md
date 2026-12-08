# Backplane MCP

Check Backplane project and thread status from an MCP client. This is for Backplane's hardware workspace.

For now, it only serves fake data. Run with `--demo` to see sample projects. Without it, the server returns nothing. See [PLAN.md](PLAN.md) for the design and [Backplane references](PLAN.md#references).

It's a local stdio server with two read-only tools:

- `list_projects`: projects with thread count, open asks and last update.
- `list_threads`: threads in one project, with a normalized `status` (`running`, `waiting_for_user`, `blocked`, `stalled`, `failed`, `ready_for_review`, `settled`, `idle`, `unknown`) plus the raw status and state.

`idle` doesn't mean done. Only `ready_for_review` means a run finished.

Not implemented: real projects, transcripts, agent launches, and HTTP, WebSocket or any other remote transport.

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

# External Backplane MCP server: engineering plan

> Historical plan. The [live adapter](README.md#live-status) now implements Path B using Backplane’s scoped status API. The current MCP surface has two read-only tools.

**Baseline:** Backplane [`v0.16.5`](https://github.com/BackplaneWorks/Backplane/tree/v0.16.5), tag reference `712ce4e351d688437a418d0935aeb6c68e296f86`. "Documented" below means read in the public docs at that tag, not executed. No bridge was installed, no hub was paired, and nothing was sent upstream. Drafted in Claude Code with Fable 5.2 at high effort and checked against the pinned public sources.

## 1. Recommendation

- **Go:** build a standalone, read-only, local stdio MCP server in its own repo against synthetic fixtures.
- **Conditional go:** a pairing-based adapter as a spike against an isolated disposable home, only to check the fixtures against real v0.16.5 behavior.
- **No-go:** live project data through a pairing credential. Live data waits for a native scoped read boundary (Path B) or a deliberate export (Path C).

The reason is that v0.16.5 documents no supported external endpoint and no read-only credential. The documented candidate, the phone protocol, authenticates with the hub token or a paired device's token. That same socket carries thread creation and deletion, project removal, restore, folder browsing and "Run in terminal". A read-only server holding that credential is read-only by promise alone.

## 2. Facts and unknowns

| Documented at v0.16.5 | Consequence |
| --- | --- |
| Settings → MCP servers configures tools for Backplane-managed agents ([MCP.md](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/docs/MCP.md)). | It is not an external connector. |
| The internal MCP server is loopback-only with per-thread, per-generation authorization, and the shim forwards to a thread's endpoint ([mcp.rs](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/native/host/src/agents/mcp.rs), [mcp_stdio.rs](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/native/host/src/agents/mcp_stdio.rs)). | Never reuse it, `--mcp-run` or agent credentials. |
| `data/1` offers `projects.list`, `threads.list` and `thread.entries` over `ws://…/ws?data=1&enc=json&token=<tok>`, with a `hello` frame carrying `proto`, `version` and `features` ([PHONE-DATA.md](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/docs/PHONE-DATA.md)). | It is a candidate read source, but the documented example puts the token in a URL. |
| The same protocol has `thread.create` (`permission: "ask"\|"auto"`), `message.send`, `ask.answer`, `thread.act` (including delete), `project.act` (including remove), `thread.restore`, `dirs.list` and `term.new`. | The documented credential covers more than reads. |
| `Project` carries `root` and `origin`; `Thread` carries `preview`; `Entry` carries `tool`, `agentOnly` and `live`. | These must be stripped or gated. |
| The hub has internal `RpcHandler`/`HttpHandler` registration and model reads; for HTTP "the pairing token is checked first" ([HUB-API.md](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/docs/HUB-API.md)). | A first-party seam is plausible, but the supplied docs do not identify an external scoped credential. |

**Unknowns (not answered by the supplied material):**
- Whether the v0.16.5 binary behaves as PHONE-DATA.md describes.
- Whether a hub home can be relocated or isolated.
- Whether reads have side effects, such as seen markers or `updatedAt` changes.
- How `thread.entries` behaves for unknown or foreign thread IDs.
- What `hello.version` contains, and whether the `status` feature is present.
- How far current main has drifted, and whether upstream wants this integration.
- Whether ChatGPT Dot can reach a Mac-local stdio server.

## 3. Paths compared

| | A. Pairing read adapter | B. Native scoped boundary | C. Deliberate export |
| --- | --- | --- | --- |
| What it is | Adapter speaks `data/1` and allowlists three methods. | First-party handler serves the three reads under a separate read-only, project-scoped, revocable credential. | Owner-initiated snapshot file in the v0 shape; the server reads only the file. |
| Credential in the MCP process | Full-authority pairing token | Scoped read token | None |
| Works without upstream | Yes | No | Only if the owner accepts an exporter that briefly holds a pairing token; otherwise it needs an upstream export. |
| Freshness | Live | Live | Stale by design; every response carries `as_of`. |
| Main risk | Confused deputy; token in URL; undocumented compatibility | Upstream may decline; auth work is theirs | Staleness; the exporter still touches the live hub. |
| Permitted use | Disposable homes only | Live data, after gates | Live data, after gates and an owner decision |

Path A's value is as evidence: it turns the fixtures from guesses into verified shapes, and it gives an upstream proposal concrete contract tests. It does not graduate to live data. If upstream declines B and the owner rejects C, the repo remains a fixture and disposable-home tool with no live path.

## 4. v0 contracts (design proposal)

**Common rules**
- Three tools, no others, over local stdio only.
- Every response carries `source` (`fixture | disposable | export | native`), `as_of` and `baseline`.
- The project allowlist and transcript opt-in live in a server-side config file. They are never tool arguments and are empty by default.
- Any hub credential is read from a 0600 file the server owns. It never appears in MCP client config, env, argv, logs or errors, and the server refuses non-loopback hosts.
- Typed errors: `hub_unreachable`, `timeout`, `unsupported_build`, `not_found`. Disallowed and nonexistent IDs return an identical `not_found`.

| Tool | Input | Output | Never returned |
| --- | --- | --- | --- |
| `list_projects` | `cursor?`, `limit ≤ 50` | `projects[{id, title, thread_count, open_asks, updated_at}]`, `next_cursor` | `root`, `origin`, marks, styling |
| `list_threads` | `project_id` (required), `cursor?`, `limit ≤ 50` | `threads[{id, title, status, raw_state, raw_status, open_asks, updated_at, parent_id}]`, `next_cursor` | `preview`, archived threads |
| `get_thread_result` | `project_id`, `thread_id` | `status`, `result_available`, and with transcript opt-in `result{text ≤ 4,000 chars, truncated, streaming, at, entry_id}` | user, tool, step, note and `agentOnly` entries; tool arguments; `copy`, `restore`, `refs` |

- `list_threads` always sends `project` upstream and re-checks every returned `thread.project`.
- `get_thread_result` reads one `thread.entries` page (40 entries) and picks the newest `assistant` entry. It verifies the reply's `thread.project` before returning anything and fails closed if that field is absent. It does not page backwards; a miss returns `result: null, reason: "not_in_recent_window"`.
- Returned text is data in a bounded field, never instructions.

**Status normalization** (`status` wins over `state` when present; the raw values are always passed through):

| Normalized | From |
| --- | --- |
| `running` | `status: active`, else `state: working` |
| `waiting_for_user` | `status: waiting`, `state: asking`, or open asks > 0 |
| `blocked`, `stalled`, `failed` | Same-named `status`; `state: failed` |
| `ready_for_review` | `status: finished` only |
| `settled` | `status: settled` |
| `idle` | `status: inactive`, or `state: idle` with no `status` |
| `unknown` | Anything else |

`idle` is never promoted to success. "Stopped by user" is not distinguishable in the supplied docs, so it is not modelled. An unreachable hub is an error, not a thread status.

## 5. Test matrix

Layers: **F** fixtures, **K** in-memory fake transport, **D** disposable hub, **C** MCP client.

| # | Scenario | Layer | Pass condition |
| --- | --- | --- | --- |
| T1 | Empty allowlist | F | No projects are listed and every other call returns `not_found`. |
| T2 | Denied vs nonexistent project | F | The responses are byte-identical. |
| T3 | Thread of project Y requested under project X | F, D | `not_found`, with no content. |
| T4 | Canary strings seeded in `root`, `origin`, `preview`, tool summaries and `agentOnly` text | F | No canary appears in any output. |
| T5 | 100k-character assistant entry | F | Text is capped and `truncated: true`. |
| T6 | Every documented state/status pair plus one undocumented value | F | The mapping matches §4; the undocumented value gives `unknown` with raw values kept. |
| T7 | `live: true` entry | F | `streaming: true`, and the thread is never `ready_for_review` on that basis. |
| T8 | Cursor round trip, `next: null`, short page after filtering | F, D | No duplicates and no loss. |
| T9 | Outbound frames recorded across the whole suite | K | Only the three read methods appear. |
| T10 | Wrong `proto`, non-allowlisted `version`, missing capability | K, D | `unsupported_build`, with zero requests sent. |
| T11 | Refused connection, timeout, mid-reply close, revoked token, both `ok: false` shapes | K, D | A typed error, no partial data, bounded retries. |
| T12 | Credential hygiene | K, D | The token is absent from logs, errors, outputs, argv and client env. |
| T13 | Hub state before and after N reads | D | The event log and `updatedAt` are unchanged. |
| T14 | Fixture text containing instructions | F | It is returned verbatim as data, and server behavior is unchanged. |
| T15 | One standard stdio MCP client | C | It answers "running, waiting for me, ready to review" from fixtures. |
| T16 | T8, T10 and T13 on current main | D | Differences are recorded. |

Fixtures are hand-written from the documented type shapes. They contain no real names, paths or transcripts and no copied upstream code or data.

## 6. Sequencing and spike gates

1. **Owner sign-off** on §10.
2. **Contracts, policy layer and fixture backend** (T1–T8, T14), with the transport behind an interface.
3. **Fake transport** (T9–T12).
4. **Client smoke** (T15). The repo is useful from this step without any hub.
5. **Disposable-home spike**, with separate owner approval to install:
   - **S0:** prove the hub cannot see the real home. Fall back to a separate macOS account or a VM if no in-app isolation is verified. If S0 fails, stop.
   - **S1:** `data/1` is served as documented.
   - **S2:** pairing and revocation work without touching the real home.
   - **S3:** confirm no scoped credential exists.
   - **S4:** reads are side-effect-free (T13).
   - **S5:** cross-project and unknown-ID behavior (T3).
   - **S6:** drift on main (T16).
6. **Live-data decision**, taking B or C.
7. **ChatGPT Dot reachability** as an independent check that gates nothing. A remote path would need its own authenticated transport and its own plan.

## 7. Go/no-go

| Item | Decision |
| --- | --- |
| Fixture server (steps 2–4) | **Go** |
| Disposable-home spike | **Go if S0 passes** |
| Live data | **No-go until all hold:** T1–T16 green; S4 proven; credential is scoped read-only and revocable (B), or the MCP process holds none (C); allowlist names one owner-chosen project; transcript text off unless opted in |
| Live data via pairing token, remote listener, internal MCP endpoint reuse, generic RPC passthrough | **No-go, not revisited in v0** |

## 8. Upstream contribution boundary

- **Offered upstream, only after the owner decides:** a short proposal for a versioned read interface covering the three reads. It would specify a credential separate from pairing, per-project scope, optional transcript scope, revocation, and the contract tests from §5.
- **Stays in this repo:** MCP schemas, status normalization, policy checks, fixtures and the adapters.
- **Not requested or touched:** internal MCP authorization, `mcp_spec`, vault access, pairing semantics.
- No fork, issue or PR happens before that decision. The backend interface makes B a drop-in swap.

## 9. Later: optional launches

Launches are a separate milestone and permission, and they require Path B with a distinct launch scope. The shape is one high-level tool that takes an allowlisted project and a prompt. Each launch is manually approved by the owner outside the MCP client. It always uses `permission: "ask"`, never `"auto"`, so native approvals and the thread lifecycle in [bots.md](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/docs/bots.md) are preserved. It includes a deduplication ID and an audit record. There is no `ask.answer`, `term.new`, shell or unattended execution, and nothing launches as a side effect of polling or transcript text. Whether `thread.create` deduplicates is undocumented.

## 10. Decisions for the owner

1. **Live-data path.** Choose between waiting for B, accepting C as the fallback if upstream declines, or staying fixtures-only. I recommend B first with C as the fallback, using an exporter that is run manually and persists no credential.
2. **Spike and outreach order.** Approve the isolated v0.16.5 install, and choose whether to contact upstream before or after it. I recommend after, so the proposal arrives with S1–S6 evidence.
3. **Transcript default.** Choose whether v0 is status-only or returns result text. I recommend status-only, with result text as a per-project opt-in.

## References

- Installed Backplane version previously verified: `v0.16.5`. [Source at that release](https://github.com/BackplaneWorks/Backplane/tree/v0.16.5). Tag reference observed: `712ce4e351d688437a418d0935aeb6c68e296f86`.
- [Backplane MCP docs](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/docs/MCP.md): Settings → MCP servers configures tools **for Backplane-managed agents**; it is not a general external orchestration connector.
- [Built-in MCP implementation](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/native/host/src/agents/mcp.rs) and [stdio shim](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/native/host/src/agents/mcp_stdio.rs): the internal MCP server binds to loopback, uses per-thread/per-generation authorization, and the shim forwards to a thread's existing endpoint. Neither should be repurposed as an external credential issuer.
- [Phone/web data protocol](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/docs/PHONE-DATA.md): documents project and thread listing and recent-entry views. Candidate local adapter, not a pledge of third-party compatibility or of read-only pairing credentials.
- [Hub extension points](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/docs/HUB-API.md): internal Rust interfaces for a possible first-party, scoped integration.
- [Bots and thread lifecycle](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/docs/bots.md): existing orchestration behavior to preserve; not an external authentication contract.

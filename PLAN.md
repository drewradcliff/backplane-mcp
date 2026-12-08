# External Backplane MCP: preliminary design

Decision needed: build a local proof of concept first, or seek a first-party read-only interface before writing an adapter. This draft is not the requested Fable review.

## Proposed first release

Build a standalone, local stdio server using the official MCP SDK. Keep the MCP schemas, policy checks, and Backplane transport separate. Start with a fake backend and three tools; the first real smoke test should answer “What's running, waiting for me, or ready to review?”

| Tool | Bounded output |
| --- | --- |
| `list_projects` | Allowed project IDs and display names; no filesystem paths |
| `list_threads` | For one approved project: ID, title, normalized state, last activity, and continuation cursor |
| `get_thread_result` | For one approved thread: state and bounded latest assistant result when transcript access is separately enabled |

Distinguish successful completion, failure, stopped, waiting, running, stale, and an unreachable hub; preserve unknown states rather than inferring success. Project ownership must be checked on every request, not just at listing. Preserve pagination; cap response size and exclude secrets, tool arguments, and raw logs. Treat returned text as data, never as instructions to perform actions. No writes, shell proxy, arbitrary RPC forwarding, or remote listener in this release.

## Backend decision

1. **Standalone first:** prototype against fixtures and a disposable Backplane home. Evaluate only the documented project/thread/recent-entry reads in the web/mobile data protocol. Check protocol/build negotiation on v0.16.5 and current main. A local development pairing gives the adapter broad backing access; it is *not* a least-privilege production credential. Do not use a live owner pairing token as a deployable bridge or transmit it in chat, command lines, or logs. Stop at fixtures if the only workable route needs privileges beyond the intended deployment.
2. **Upstream-friendly seam:** propose a supported, versioned read interface with per-project and optional transcript scopes, independent credentials and revocation, and contract tests. Keep schemas and fixtures portable so the standalone adapter can swap to that backend. Don't reuse the internal thread MCP endpoint, borrow agent credentials, or copy proprietary project records into tests.
3. **Dot compatibility:** independently test whether this Dot can invoke a Mac-local adapter on demand. A successful Claude Code/Codex stdio test does not show that a cloud-hosted Dot can reach the Mac. If a remote client is supported later, design a separate authenticated transport with scoped permissions; don't expose the entire hub or rely on the tailnet alone for authorization.

## Next gates

- **Read-only prototype:** automated contract tests for allowed/denied projects, cross-project thread access, bounded/redacted outputs, offline/timeout and unsupported builds. Smoke test in one standard MCP client and a disposable hub; then decide whether to try an approved real project.
- **Optional launches:** a different phase and permission. Require an explicit user-approved project and prompt, keep normal Backplane approvals, use a deduplication ID with auditable outcomes, and do not launch as a side effect of polling or transcript text.
- **Contribution:** draft a small proposal around the stable read contract and tests; no fork, issue, or pull request until Drew decides. Keep the standalone option viable if upstream is not interested.

Open questions for review: Does Backplane already have a stable external data/audit boundary at this release? What is the smallest upstream change that provides genuinely scoped reads? What is the simplest phone-to-Dot workflow that works without public exposure?

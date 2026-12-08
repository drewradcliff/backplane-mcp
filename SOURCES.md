# Public source baseline

- Installed Backplane version previously verified: `v0.16.5`. [Source at that release](https://github.com/BackplaneWorks/Backplane/tree/v0.16.5). Tag reference observed: `712ce4e351d688437a418d0935aeb6c68e296f86`.
- [Backplane MCP docs](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/docs/MCP.md): Settings → MCP servers configures tools **for Backplane-managed agents**; it is not a general external orchestration connector.
- [Built-in MCP implementation](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/native/host/src/agents/mcp.rs) and [stdio shim](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/native/host/src/agents/mcp_stdio.rs): the internal MCP server binds to loopback, uses per-thread/per-generation authorization, and the shim forwards to a thread's existing endpoint. Neither should be repurposed as an external credential issuer.
- [Phone/web data protocol](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/docs/PHONE-DATA.md): documents project and thread listing and recent-entry views. Candidate local adapter, not a pledge of third-party compatibility or of read-only pairing credentials.
- [Hub extension points](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/docs/HUB-API.md): internal Rust interfaces for a possible first-party, scoped integration.
- [Bots and thread lifecycle](https://github.com/BackplaneWorks/Backplane/blob/v0.16.5/docs/bots.md): existing orchestration behavior to preserve; not an external authentication contract.

No install, live project/transcript reads, auth changes, upstream outreach, or package publishing were performed.

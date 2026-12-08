# Backplane MCP

Planning repository for a provider-neutral MCP server that gives **external** assistants scoped access to Backplane projects and thread status. This is for BackplaneWorks' hardware workspace, not other products with the same name.

**Status:** Engineering plan complete. Claude Code ran Fable 5.2 at high effort. No server or launcher, no credentials, and no deployment.

- [Engineering plan](PLAN.md)
- [Public source references](SOURCES.md)

The first milestone is read-only: list approved projects, see which threads are running or waiting for input, and read a bounded latest result. Backplane remains responsible for running agents. A Dot integration is one possible client, not a dependency.

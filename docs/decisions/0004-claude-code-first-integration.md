# ADR-0004: Claude Code as the First Integration

- Status: Accepted
- Date: 2026-12-06
- Deciders: RepoSense maintainers
- Related: [docs/CLAUDE_INTEGRATION.md](../CLAUDE_INTEGRATION.md) · [ARCHITECTURE.md §9–10](../../ARCHITECTURE.md#9-claude-code-integration)

## Context

RepoSense targets developers who work with AI coding agents. Agents typically start a session with no knowledge of the repository's Git state. Several agents and editors exist (Claude Code, Codex, Cursor, VS Code-based agents), each with different extension mechanisms. Building all integrations at once would delay the MVP and risk coupling the core to one agent's assumptions.

Claude Code offers two mechanisms that fit RepoSense directly:

- **Hooks**, including a `SessionStart` event whose command output can be added to the session context — enabling *automatic* activation.
- **Skills**, which the user can invoke as `/reposense` — enabling *manual* activation.

(Exact protocol details are subject to verification; see [docs/CLAUDE_INTEGRATION.md §10](../CLAUDE_INTEGRATION.md#10-verification-checklist).)

## Decision

- Claude Code is the **only** agent integration in the MVP, providing:
  - a SessionStart hook running `reposense hook claude-session-start`;
  - a `/reposense` skill that instructs Claude to use the RepoSense CLI;
  - `reposense install claude` / `uninstall claude`.
- The integration is a thin adapter in `src/integrations/claude/`. The core (`core`, `session`, `analyzers`, `git`, `storage`, `formatters`, `schemas`, `config`) must not import it or contain Claude-specific logic, apart from the `claude` output format, which is a general-purpose compact agent format.
- Future integrations (Codex, Cursor, VS Code) follow the same adapter pattern ([ARCHITECTURE.md §10](../../ARCHITECTURE.md#10-future-agent-integrations)).

## Alternatives Considered

| Option | Pros | Cons |
|---|---|---|
| **Claude Code first** (chosen) | Automatic and manual activation both available; aligned with primary users; fast path to value. | Dependency on an external, evolving protocol; early users limited to Claude Code. |
| Generic CLI only, no integration | Smallest scope. | Misses the core value: context at session start without user effort. |
| Several agents at once | Broader reach. | Slower MVP; lowest-common-denominator design; more protocols to verify. |
| MCP server as the first integration | Agent-agnostic protocol. | Context is pulled on demand by the agent, not pushed at session start; still needs per-agent configuration. Candidate for a future integration. |

## Consequences

- Protocol risk is concentrated in one module and covered by contract tests on fixtures; release requires verification against official documentation ([PRD.md §21](../../PRD.md#21-release-criteria-v010)).
- The `claude` format is designed to be reusable by other agents (plain text, delimited, budgeted).
- Installer must modify user configuration safely ([SECURITY.md §12](../../SECURITY.md#12-hook-installation-security)).
- An MCP server remains a candidate future integration and would reuse the core and the JSON schema.

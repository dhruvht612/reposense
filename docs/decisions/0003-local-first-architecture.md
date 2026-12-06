# ADR-0003: Local-First Architecture

- Status: Accepted
- Date: 2026-12-06
- Deciders: RepoSense maintainers
- Related: [SECURITY.md §15–16](../../SECURITY.md#15-privacy-and-data-collection) · [DATA_MODEL.md](../../DATA_MODEL.md) · [TECHNICAL_SPEC.md §11](../../TECHNICAL_SPEC.md#11-configuration-management)

## Context

RepoSense inspects private source repositories and runs automatically at the start of coding sessions. Users must be able to trust that it does not leak repository metadata, that it works offline, and that it adds no account or service dependency. Session awareness requires remembering previous scans.

## Decision

- All analysis runs **locally** against the local repository. **No network access** in any MVP command — including no `git fetch` and no hosting-provider APIs.
- **No telemetry**, analytics or crash reporting.
- Session state is stored in a **local SQLite database** (better-sqlite3) in a per-user RepoSense home directory, outside any repository.
- **AI is optional.** Core functionality never requires an AI provider or API key. The Claude Code integration only hands RepoSense's report to Claude Code; RepoSense itself makes no model calls.
- Any future network-capable feature (opt-in fetch, GitHub integration, AI insights) must be opt-in, isolated in its own module, and approved by a new ADR amending this one.

## Alternatives Considered

| Option | Pros | Cons |
|---|---|---|
| **Local-only with SQLite** (chosen) | Private; offline; no accounts; simple deployment; fast queries; transactional. | Remote freshness limited to last fetch; no cross-machine history; native module dependency. |
| Local with JSON files | No native module. | Concurrency between simultaneous sessions is error-prone; no transactions; harder querying and retention. |
| Store state inside `.git/` | Travels with the repository. | Writes into the repository; may be affected by Git maintenance; violates the spirit of read-only operation. |
| Hosted service | Cross-machine history; team features. | Privacy risk; accounts; operating cost; contradicts the product's positioning. |
| Auto-fetch before scanning | Fresher remote data. | Network access, credentials prompts, latency, and writes to refs; conflicts with ADR-0005. |

## Consequences

- Remote comparisons are explicitly "as of the last fetch", with freshness reporting ([docs/BRANCH_ANALYSIS.md §8](../BRANCH_ANALYSIS.md#8-remote-synchronization-freshness)).
- Session history is per machine and per OS environment (Windows and WSL are separate; [OQ-06](../../DECISIONS.md#open-technical-questions)).
- Data the user shares with an AI provider is governed by the user's Claude Code setup; RepoSense documents what its hook output contains.
- Success metrics cannot rely on telemetry ([PRD.md §18](../../PRD.md#18-success-metrics)).

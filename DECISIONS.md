# Architecture Decisions

This is the index of RepoSense's architecture decisions and open technical questions. Decisions are recorded as Architecture Decision Records (ADRs) in [docs/decisions/](docs/decisions/).

## How decisions work

- An ADR records one significant decision: its context, the decision, alternatives considered, consequences and status.
- Statuses: `Proposed` → `Accepted` → (optionally) `Superseded by ADR-NNNN` or `Deprecated`.
- Accepted ADRs are not edited except for typos and links. To change a decision, write a new ADR that supersedes it.
- AI coding agents and contributors must not silently deviate from an accepted decision ([AGENTS.md §11](AGENTS.md#11-architecture-decisions)).
- New ADRs use the next number and the template at the end of this file.

## Decision log

| ADR | Title | Status | Date |
|---|---|---|---|
| [0001](docs/decisions/0001-typescript-and-nodejs.md) | TypeScript and Node.js | Accepted | 2026-12-06 |
| [0002](docs/decisions/0002-git-cli-as-source-of-truth.md) | Git CLI as the source of truth | Accepted | 2026-12-06 |
| [0003](docs/decisions/0003-local-first-architecture.md) | Local-first architecture | Accepted | 2026-12-06 |
| [0004](docs/decisions/0004-claude-code-first-integration.md) | Claude Code as the first integration | Accepted | 2026-12-06 |
| [0005](docs/decisions/0005-read-only-by-default.md) | Read-only by default | Accepted | 2026-12-06 |
| [0006](docs/decisions/0006-local-web-dashboard.md) | Local web dashboard | Accepted | 2026-12-06 |
| [0007](docs/decisions/0007-node-sqlite-instead-of-better-sqlite3.md) | Built-in `node:sqlite` instead of `better-sqlite3` | Accepted | 2026-12-07 |
| [0008](docs/decisions/0008-claude-code-plugin-distribution.md) | Claude Code plugin with a committed single-file bundle | Accepted | 2026-12-07 |

## Established product decisions

Confirmed decisions from the product brief. Changing any of them requires a new ADR.

| Decision | Selection | Recorded in |
|---|---|---|
| Project / repository name | RepoSense / `reposense` | [PRD.md](PRD.md) |
| Language / runtime | TypeScript / Node.js | ADR-0001 |
| CLI framework | Commander.js | [TECHNICAL_SPEC.md §4](TECHNICAL_SPEC.md#4-dependency-responsibilities) |
| Git execution | Git CLI via Execa | ADR-0002 |
| Validation | Zod | [TECHNICAL_SPEC.md §4](TECHNICAL_SPEC.md#4-dependency-responsibilities) |
| Local database | SQLite via built-in `node:sqlite` | ADR-0003, ADR-0007, [DATA_MODEL.md](DATA_MODEL.md) |
| Testing | Vitest | [TESTING.md](TESTING.md) |
| Output formats | Terminal, JSON, Markdown, Claude | [TECHNICAL_SPEC.md §12](TECHNICAL_SPEC.md#12-output-formats-and-schemas) |
| Architecture | Modular, agent-independent core | [ARCHITECTURE.md](ARCHITECTURE.md), ADR-0004 |
| Initial integration | Claude Code (SessionStart hook + `/reposense` skill) | ADR-0004 |
| Operating model / AI dependency | Local-first; AI optional | ADR-0003 |
| Default safety | Read-only | ADR-0005 |
| Second interface | Local, read-only web dashboard (React + Vite UI, `node:http` API) | ADR-0006 |
| Claude Code distribution | Plugin with a committed single-file bundle, plus `install claude` for npm users | ADR-0008 |

## Smaller decisions made in Phase 0

These follow from the established decisions and are recorded here rather than as full ADRs.

| ID | Decision | Rationale | Where |
|---|---|---|---|
| D-01 | No Chalk; terminal styling with `node:util` `styleText`. Supersedes the "Chalk" line in the original README. | Built-in since Node 22; one fewer dependency. | [TECHNICAL_SPEC.md §4](TECHNICAL_SPEC.md#4-dependency-responsibilities) |
| D-02 | npm as package manager; single package, no monorepo. | Simplest option; matches the original README. | [TECHNICAL_SPEC.md §3](TECHNICAL_SPEC.md#3-package-management) |
| D-03 | Minimum Node.js 22.13 (raised from 22.12 by ADR-0007: first 22.x with unflagged `node:sqlite`); minimum Git 2.30. | Supported LTS lines; Git features needed (`--end-of-options`, `%(worktreepath)`). | [TECHNICAL_SPEC.md §1](TECHNICAL_SPEC.md#1-supported-nodejs-version-policy) |
| D-04 | Database lives in a per-user RepoSense home, never in the repository. | Cannot be committed; shared across repositories and worktrees; no repository writes. | [TECHNICAL_SPEC.md §11.1](TECHNICAL_SPEC.md#111-reposense-home) |
| D-05 | The database stores ref tips, not commit history; commit details are read from Git when needed. | Follows ADR-0002; minimizes stored data. | [DATA_MODEL.md](DATA_MODEL.md) |
| D-06 | "Orphaned" means unrelated history (Git's meaning); deleted upstream is `upstream: gone`. | Avoids conflicting terminology. | [docs/BRANCH_ANALYSIS.md §10](docs/BRANCH_ANALYSIS.md#10-orphaned-unrelated-branches) |
| D-07 | `scan` records a snapshot by default; other analysis commands do not. | Gives `since-last-session` a baseline without extra steps; `--no-record` opts out. | [docs/SESSION_TRACKING.md](docs/SESSION_TRACKING.md) |
| D-08 | `src/types` from the original README is renamed `src/schemas`, and a `src/git` module is added. | Zod schemas are the source of types; Git execution is isolated. | [ARCHITECTURE.md §3](ARCHITECTURE.md#3-module-boundaries) |
| D-09 | `git merge-tree` is not allowlisted. | It writes objects to the object database. | [SECURITY.md §2](SECURITY.md#2-read-only-by-default-behavior) |
| D-10 | Internal command `reposense hook claude-session-start` is the hook entry point. | Keeps the hook a thin adapter over the same binary. | [docs/CLAUDE_INTEGRATION.md](docs/CLAUDE_INTEGRATION.md) |

## Open technical questions

Each question has a recommended approach. **Provisional** means the MVP implements the recommendation but the question stays open until verified. When resolved, record the outcome here (and write an ADR if the decision is significant).

### OQ-01 — Correct Claude Code hook protocol

- **Problem:** RepoSense depends on the SessionStart hook's stdin fields, output format, exit-code semantics, timeout behavior, size limits, and how Windows executes hook commands. These are owned by Anthropic and can change.
- **Approaches:** (a) plain-text stdout as context; (b) JSON stdout with `hookSpecificOutput.additionalContext`; (c) support both, selected by detected Claude Code version.
- **Recommendation:** (b), with the protocol isolated in `src/integrations/claude/protocol.ts` and fixture-based contract tests. Verify every item in [docs/CLAUDE_INTEGRATION.md §10](docs/CLAUDE_INTEGRATION.md#10-verification-checklist) before Phase 4 completes.
- **Status:** Provisional; blocks Phase 4 completion.

### OQ-02 — Reliable default branch detection

- **Problem:** `origin/HEAD` may be missing or outdated; repositories may use `develop`, `trunk` or unusual names; some have no remote.
- **Approaches:** remote HEAD symref; conventional names; `init.defaultBranch`; most-merged-into branch heuristics; hosting API (network, excluded).
- **Recommendation:** ordered strategies with `source`/`confidence` reporting and a config override ([docs/BRANCH_ANALYSIS.md §3](docs/BRANCH_ANALYSIS.md#3-default-branch-detection)). No heuristics based on merge graphs in the MVP.
- **Status:** Provisional; revisit with user feedback.

### OQ-03 — Git worktree handling

- **Problem:** worktrees share refs but have separate HEAD, index, working tree, operation state and possibly `FETCH_HEAD`. Agents in different worktrees may touch the same files.
- **Approaches:** analyze only the current worktree; additionally list other worktrees; additionally run `status` in other worktrees for overlap detection.
- **Recommendation:** MVP analyzes the current worktree fully, lists all worktrees and their branches, and (MVP-should, FR-025) runs a bounded `status` in other non-prunable worktrees to detect dirty-file overlap. Baselines are per worktree; repository identity is per common dir.
- **Status:** Provisional.

### OQ-04 — Repository identity across different paths

- **Problem:** the same repository can be moved, re-cloned, accessed via symlinks, network paths, or WSL vs. Windows paths.
- **Approaches:** canonical common-dir path; root-commit fingerprint; remote URL; a RepoSense ID written into `.git/` (rejected: writes into the repository).
- **Recommendation:** canonical common-dir path as the key; store root-commit and origin-URL fingerprints for Future re-linking ([DATA_MODEL.md §3](DATA_MODEL.md#3-repository-identity)).
- **Status:** Provisional.

### OQ-05 — Remote synchronization freshness

- **Problem:** only local remote-tracking refs are available; `FETCH_HEAD` mtime is repository-wide and imperfect.
- **Approaches:** `FETCH_HEAD` mtime; per-ref reflog timestamps (`git log -g`); opt-in fetch; hosting API.
- **Recommendation:** `FETCH_HEAD` mtime across all worktrees for the MVP, with strict wording rules; evaluate per-ref reflog timestamps for v0.2; opt-in `--fetch` is Future and requires an ADR amending ADR-0005.
- **Status:** Provisional.

### OQ-06 — Windows and WSL interoperability

- **Problem:** Windows Git vs. WSL Git on the same files; path formats (`C:\`, `/mnt/c/`, `\\wsl$\`); performance of cross-filesystem access; which shell Claude Code uses for hooks on Windows; `node:sqlite` availability per Node line.
- **Approaches:** treat each environment independently; translate paths between environments.
- **Recommendation:** treat each environment independently (separate RepoSense homes and identities); document that installing in both environments installs two hooks only if Claude Code is used in both. No path translation in the MVP.
- **Status:** Provisional; needs testing on real setups.

### OQ-07 — SQLite: native module availability and schema migrations

- **Problem:** `better-sqlite3` is a native module; prebuilt binaries may lag new Node.js releases or be missing for some platforms, and a build fallback needs a compiler. Migrations must be safe with concurrent sessions.
- **Approaches:** `better-sqlite3`; built-in `node:sqlite` (unflagged since Node 22.13.0, still marked experimental); JSON files.
- **Evidence (2026-12-07):** on Node v22.19.0, `node:sqlite` loads without a flag and supports every feature `src/storage` uses. The differences: no transaction helper, no `.pragma()` method, extra named-parameter keys rejected, and an `ExperimentalWarning` on stderr. Claude Code plugins have no install step for native modules. [ADR-0007](docs/decisions/0007-node-sqlite-instead-of-better-sqlite3.md) proposes switching.
- **Recommendation:** `node:sqlite` ([ADR-0007](docs/decisions/0007-node-sqlite-instead-of-better-sqlite3.md), Accepted 2026-12-07). It is loaded lazily, so analysis never depends on it, and storage degrades gracefully when it fails to load. Use forward-only, transactional migrations with backups ([DATA_MODEL.md §9](DATA_MODEL.md#9-migration-strategy)).
- **Status:** Resolved by ADR-0007. Existing `reposense.db` files opened without migration on 2026-12-07.

### OQ-08 — Handling very large repositories

- **Problem:** monorepos with millions of commits, thousands of branches and hundreds of thousands of files can exceed time budgets, particularly in the hook.
- **Approaches:** caps and timeouts; skipping untracked scan; relying on Git features (`core.untrackedCache`, `fsmonitor` — disabled by RepoSense for security, see [SECURITY.md §5](SECURITY.md#5-repository-configuration-hardening)); commit-graph usage (automatic in Git); incremental caching in the database.
- **Recommendation:** caps, deadlines and partial reports in the MVP; measure on the large reference repository; consider allowing the user (never the repository) to re-enable the user's own trusted fsmonitor via user config in a later version. No result caching in the MVP.
- **Status:** Open; measure in Phase 5.

### OQ-09 — Session boundaries across resumed Claude sessions

- **Problem:** whether `session_id` is preserved when a Claude Code session is resumed, and how `clear` and `compact` relate to sessions, is not confirmed.
- **Approaches:** key sessions on `session_id` only; key on `session_id` + `source`; time-gap heuristics.
- **Recommendation:** key on `session_id`; on `resume` compare against the latest scan of the *same* session if one exists, otherwise against the previous session; `clear` starts a new RepoSense session; `compact` re-injects context without recording ([docs/SESSION_TRACKING.md §3](docs/SESSION_TRACKING.md#3-session-identification)).
- **Status:** Provisional; depends on OQ-01 verification.

### OQ-10 — Merge-conflict prediction

- **Problem:** predicting conflicts between branches requires a merge simulation; `git merge-tree --write-tree` (Git ≥ 2.38) writes tree/blob objects into the object database.
- **Approaches:** `merge-tree` (writes objects); file-overlap heuristics (no writes); temporary object directory via `GIT_OBJECT_DIRECTORY` + alternates (complex).
- **Recommendation:** MVP ships only the file-overlap heuristic (FR-025). Conflict prediction is Future and needs an ADR deciding whether object writes are acceptable under ADR-0005.
- **Status:** Deferred.

### OQ-11 — Hook command path resolution

- **Problem:** the hook command may run with a different `PATH` than the user's shell (GUI launches, version managers such as nvm), so `reposense` may not be found; an absolute path breaks when Node or RepoSense is upgraded or moved.
- **Approaches:** bare `reposense`; absolute path to the installed binary; absolute Node path + script path.
- **Recommendation:** install the bare command `reposense hook claude-session-start` when `reposense` resolves on `PATH` at install time; otherwise write the absolute path to the binary and warn. `install` prints which form it used; `docs/TROUBLESHOOTING.md` covers the failure.
- **Status:** Provisional.

### OQ-12 — Base ref: remote-tracking vs. local default branch

- **Problem:** "behind main" can mean behind local `main` or behind `origin/main`; they differ when local `main` is not updated.
- **Recommendation:** use `origin/main` when it exists (config `baseRef: remote`), with `LOCAL_DEFAULT_BEHIND_REMOTE` when local lags ([docs/BRANCH_ANALYSIS.md §3.2](docs/BRANCH_ANALYSIS.md#32-base-ref-selection-provisional)).
- **Status:** Provisional.

### OQ-13 — Name and package availability

- **Problem:** the npm package name `reposense` may be unavailable, and an unrelated open-source project with the same name (a Git contribution-analysis tool) is believed to exist **[VERIFY]**, which could confuse users and search results.
- **Recommendation:** keep the established product name; before first publish, check npm and existing projects; publish under a scope if needed; state clearly in the README what this RepoSense is.
- **Status:** Open; resolve before Phase 5 packaging.

## ADR template

```markdown
# ADR-NNNN: Title

- Status: Proposed | Accepted | Superseded by ADR-NNNN | Deprecated
- Date: YYYY-MM-DD
- Deciders: <names or roles>
- Related: <links>

## Context
What problem or force requires a decision?

## Decision
What we decided, stated precisely.

## Alternatives Considered
Each option with its pros and cons.

## Consequences
Positive, negative, and follow-up work.
```

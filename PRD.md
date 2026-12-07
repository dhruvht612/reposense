# RepoSense — Product Requirements Document

| Field | Value |
|---|---|
| Product | RepoSense |
| Tagline | Know your codebase before you change it. |
| Document status | Approved baseline for MVP (v0.1.0) |
| Implementation status | **Not started.** No feature described here exists yet. |
| Last updated | 2026-12-06 |
| Related | [ARCHITECTURE.md](ARCHITECTURE.md) · [TECHNICAL_SPEC.md](TECHNICAL_SPEC.md) · [SECURITY.md](SECURITY.md) · [ROADMAP.md](ROADMAP.md) · [DECISIONS.md](DECISIONS.md) |

Requirement identifiers used in this document:

- `FR-xxx` — functional requirement
- `NFR-xxx` — non-functional requirement
- `SEC-xxx` — security requirement (detailed in [SECURITY.md](SECURITY.md))
- `UX-xxx` — user experience requirement
- `US-xxx` — user story
- `AC-xxx` — acceptance criterion

Priority labels: **MVP** (required for v0.1.0), **MVP-should** (in v0.1.0 if schedule allows; release is not blocked), **Future** (explicitly out of v0.1.0).

---

## 1. Executive Summary

RepoSense is a local-first, read-only Git intelligence tool. It inspects a Git repository using the Git CLI and produces a structured report that answers the questions a developer or AI coding agent should answer before changing code: which branch am I on, what is uncommitted, which branches are behind or diverged from the default branch, what changed recently, and what changed since the last working session.

The core engine is a TypeScript/Node.js library and CLI that is independent of any editor or agent. The first integration is Claude Code: a `SessionStart` hook injects a concise repository summary when a session begins, and a `/reposense` skill lets the user request deeper analysis on demand.

RepoSense never modifies Git state. It needs no network access and no AI service.

## 2. Product Vision

Every coding session — human or agent — starts with an accurate, honest picture of the repository's state, so that nobody builds on a stale branch, overwrites uncommitted work, or duplicates changes made elsewhere.

Long-term, RepoSense becomes the shared repository-awareness layer that multiple coding agents and editors consume through one stable report format.

## 3. Problem Statement

Developers increasingly work across many branches, worktrees, contributors and AI coding agents at once. Git holds all the information needed to understand the repository's state, but extracting it requires many commands, careful interpretation and context the developer may have lost between sessions. AI coding agents typically start a session with no knowledge of repository state at all.

The resulting failures are common and costly:

- Work begins on a branch that is far behind `main`, leading to painful merges.
- Uncommitted or untracked work is overlooked, then lost or tangled with new changes.
- A branch has diverged from its upstream and nobody notices until a push is rejected.
- Branches whose remote counterpart was deleted linger and confuse everyone.
- Two agents in two worktrees edit the same files.
- After a break, nobody knows what was merged, pushed or rewritten in the meantime.
- Reports of "up to date with origin" are trusted even though nobody has fetched in a week.

## 4. Target Users

| Segment | Description |
|---|---|
| Primary | Individual developers who use Claude Code in local Git repositories. |
| Secondary | Developers running several AI coding agents in parallel across branches or worktrees. |
| Secondary | Maintainers of repositories with many contributors and long-lived branches. |
| Future | Users of other agents and editors (Codex, Cursor, VS Code) and teams wanting shared repository-health insight. |

## 5. User Personas

**Priya — Senior full-stack developer.** Works on 3–6 feature branches at once and switches between them daily. Uses Claude Code for most implementation work. Wants to know, before asking Claude to change anything, whether her branch is behind `main` and whether she left uncommitted work behind.

**Marcus — Multi-agent power user.** Runs two or three Claude Code sessions concurrently in separate Git worktrees. Wants each agent to know which branches are checked out elsewhere and which files other branches are already touching.

**Elena — Open-source maintainer.** Maintains a repository with dozens of contributor branches. Wants a quick inventory of stale branches, branches whose upstream was deleted, and what landed on `main` this week.

**The agent — Claude Code (non-human consumer).** Starts each session with no repository context. Needs a compact, accurate, clearly-bounded summary it can trust, and must be able to tell repository data apart from instructions.

## 6. User Pain Points

| ID | Pain point | Persona |
|---|---|---|
| P-1 | "I don't know if my branch is behind `main` until I try to merge." | Priya, Marcus |
| P-2 | "I come back after a weekend and have no idea what changed." | Priya, Elena |
| P-3 | "My agent starts coding without knowing there is uncommitted work." | Priya, agent |
| P-4 | "Two agents edited the same file in different worktrees." | Marcus |
| P-5 | "There are 40 branches and I don't know which are dead." | Elena |
| P-6 | "Git said 'up to date' but I hadn't fetched in days." | All |
| P-7 | "I have to run six Git commands and interpret them myself." | All |

## 7. Product Goals

| ID | Goal | Measured by |
|---|---|---|
| G-1 | Give an accurate repository-state summary in under two seconds for typical repositories. | NFR-001, test matrix |
| G-2 | Give AI coding agents useful repository context automatically at session start. | FR-050 – FR-055 |
| G-3 | Explain what changed since the previous session. | FR-030 – FR-035 |
| G-4 | Never modify Git state or lose user work. | SEC-001, read-only regression tests |
| G-5 | Be honest about the limits of local data, especially remote freshness. | UX-003, [BRANCH_ANALYSIS.md](docs/BRANCH_ANALYSIS.md) |
| G-6 | Keep the core reusable for future agents and editors. | Architecture boundaries in [ARCHITECTURE.md](ARCHITECTURE.md) |

## 8. Non-Goals

The following are explicitly **not** goals for the MVP, and some are not goals at all:

- RepoSense is not a Git client. It does not commit, merge, rebase, checkout, stage, reset, clean, fetch, pull, push or delete anything (see [SECURITY.md](SECURITY.md)).
- No graphical user interface other than the local, read-only web dashboard (§10.9, [ADR-0006](docs/decisions/0006-local-web-dashboard.md)). No hosted, shared or network-accessible UI.
- No hosted service, account system, or telemetry.
- No dependency on an AI provider. AI-assisted insights are Future and opt-in.
- No integration with GitHub/GitLab APIs (pull requests, CI status) in the MVP.
- No code-quality, lint, or static-analysis features. RepoSense analyzes Git metadata, not source semantics.
- No real-time file watching or background daemon in the MVP.
- No support for non-Git version control systems.
- No support for bare repositories in the MVP (they have no working tree).

## 9. Core Use Cases

| ID | Use case | Primary surface |
|---|---|---|
| UC-1 | Start a Claude Code session and automatically receive repository context. | SessionStart hook |
| UC-2 | Run a full repository scan from the terminal. | `reposense scan` |
| UC-3 | Check working-tree state and in-progress operations. | `reposense status` |
| UC-4 | Review synchronization of all local branches. | `reposense branches` |
| UC-5 | Compare the current branch with the default branch or any ref. | `reposense compare <base>` |
| UC-6 | Review recent commit activity. | `reposense history --since 7d` |
| UC-7 | Find out what changed since the last session. | `reposense since-last-session` |
| UC-8 | Ask Claude for a deeper repository investigation. | `/reposense` skill |
| UC-9 | Feed repository state into scripts or other tools. | `--json` output |
| UC-10 | Install and remove the Claude Code integration safely. | `reposense install claude` / `uninstall claude` |
| UC-11 | Explore branches, commits, working-tree changes, findings and session history visually. | `reposense dashboard` |

## 10. Functional Requirements

Each requirement lists its priority. Detailed behavior lives in the linked specifications; when a specification and this document disagree, raise it — do not silently pick one (see [AGENTS.md](AGENTS.md)).

### 10.1 Repository intelligence

| ID | Requirement | Priority |
|---|---|---|
| FR-001 | Discover the repository from the working directory (or `--cwd`): worktree root, Git directory, and common Git directory. Report a clear error when not inside a Git worktree, and when the repository is bare. | MVP |
| FR-002 | Detect the current branch. Detect and report detached HEAD (with commit ID) and unborn branches (repository with no commits). | MVP |
| FR-003 | Detect the default branch using the ordered strategy in [BRANCH_ANALYSIS.md §3](docs/BRANCH_ANALYSIS.md#3-default-branch-detection), and report which strategy succeeded and its confidence. Report "unknown" rather than guess when no strategy succeeds. | MVP |
| FR-004 | Inspect the working tree: counts and file lists (capped) for staged, unstaged, untracked, deleted, renamed and conflicted paths. | MVP |
| FR-005 | Detect in-progress operations: merge, rebase (interactive and apply), cherry-pick, revert, bisect. | MVP |
| FR-006 | Enumerate worktrees of the repository, with path, checked-out branch, and whether each is the current worktree. | MVP |
| FR-007 | Enumerate remotes with credential-free URLs and report remote-tracking freshness (time of last fetch where determinable). | MVP |

### 10.2 Branch intelligence

| ID | Requirement | Priority |
|---|---|---|
| FR-010 | For every analyzed local branch with a configured upstream, compute ahead/behind counts against the upstream's local remote-tracking ref. | MVP |
| FR-011 | For every analyzed local branch, compute ahead/behind counts against the default branch's comparison ref. | MVP |
| FR-012 | Classify each comparison as `synchronized`, `ahead`, `behind`, `diverged` or `unrelated`, using the semantics in [BRANCH_ANALYSIS.md](docs/BRANCH_ANALYSIS.md). | MVP |
| FR-013 | Mark branches as `stale` when the tip commit's committer date is older than a configurable threshold (default 30 days). | MVP |
| FR-014 | Detect branches with no configured upstream (`no-upstream`) and branches whose configured upstream ref no longer exists locally (`upstream-gone`). | MVP |
| FR-015 | Compare two refs (default: current HEAD against a given base): ahead/behind, merge base, commits unique to each side (capped), and changed files since the merge base. | MVP |
| FR-016 | Report whether each local branch is fully merged into the default branch (reachability-based; squash merges are not detected — see [BRANCH_ANALYSIS.md §9](docs/BRANCH_ANALYSIS.md#9-merged-branches)). | MVP |
| FR-017 | Report when a branch is checked out in another worktree. | MVP |
| FR-018 | Detect branches with no common history with the default branch (`unrelated`). | MVP |
| FR-019 | Limit analysis to a configurable number of most recently updated branches (default 50) and report how many were skipped. | MVP |

### 10.3 Change intelligence

| ID | Requirement | Priority |
|---|---|---|
| FR-020 | List recent commits on the current branch within a time window (default 7 days) and count limit. | MVP |
| FR-021 | Optionally list recent commits across all local branches, deduplicated. | MVP |
| FR-022 | Provide file-level change summaries (status letter, path, insertions/deletions) for commits and ranges. | MVP |
| FR-023 | Summarize changes of the current branch against the default branch since their merge base (files and line stats). | MVP |
| FR-024 | Report line statistics separately for staged and unstaged changes. | MVP |
| FR-025 | Warn when files changed on the current branch (since merge base with default) are also changed on other local branches or are dirty in other worktrees ("file overlap"). | MVP-should |
| FR-026 | Predict textual merge conflicts between branches. | Future (see [DECISIONS.md, OQ-10](DECISIONS.md#open-technical-questions)) |

### 10.4 Session awareness

| ID | Requirement | Priority |
|---|---|---|
| FR-030 | Record a compact snapshot of each recorded scan (ref tips, HEAD, working-tree summary, findings) in a local SQLite database outside the repository. | MVP |
| FR-031 | Associate recorded scans with sessions, identified as defined in [SESSION_TRACKING.md](docs/SESSION_TRACKING.md). | MVP |
| FR-032 | Compare the current repository state with the baseline scan from the previous session: new, deleted, advanced and rewritten branches; new commits per branch; HEAD changes; working-tree changes; remote fetch activity. | MVP |
| FR-033 | Report branches that became merged into the default branch since the baseline, and the number of commits added to the default branch. | MVP |
| FR-034 | Handle missing baselines, unreachable baseline commits (history rewritten or garbage-collected) and schema mismatches without failing the scan. | MVP |
| FR-035 | Prune stored data according to the retention policy in [DATA_MODEL.md §8](DATA_MODEL.md#8-retention-policy). | MVP |

### 10.5 Output and reporting

| ID | Requirement | Priority |
|---|---|---|
| FR-040 | Human-readable terminal output with optional color. | MVP |
| FR-041 | JSON output that validates against a versioned schema (`schemaVersion`). | MVP |
| FR-042 | Markdown output suitable for pasting into issues or notes. | MVP |
| FR-043 | Claude-friendly output: compact, prioritized, bounded in size, and clearly delimited as untrusted repository data. | MVP |
| FR-044 | Produce findings with a stable code, severity, plain-language message and, where useful, a suggested read-only next step. | MVP |

### 10.6 Claude Code integration

| ID | Requirement | Priority |
|---|---|---|
| FR-050 | Provide a hook command for Claude Code's `SessionStart` event that scans the session's working directory. | MVP |
| FR-051 | Return the Claude-format report to Claude Code using the documented hook output protocol (see [CLAUDE_INTEGRATION.md](docs/CLAUDE_INTEGRATION.md)). | MVP |
| FR-052 | Provide a `/reposense` skill that instructs Claude how to run RepoSense commands for deeper analysis. | MVP |
| FR-053 | `reposense install claude` installs the hook and skill, preserving existing settings, with dry-run and backup. | MVP |
| FR-054 | `reposense uninstall claude` removes only what RepoSense installed. | MVP |
| FR-055 | The hook never blocks or breaks a Claude Code session: it enforces a time budget, degrades to partial output, and exits successfully on internal errors. | MVP |

### 10.7 Configuration

| ID | Requirement | Priority |
|---|---|---|
| FR-060 | Support user configuration, an optional repository configuration file, environment variables and CLI flags with the precedence defined in [TECHNICAL_SPEC.md §11](TECHNICAL_SPEC.md#11-configuration-management). | MVP |

### 10.8 Future functional areas (not in MVP)

| ID | Requirement | Priority |
|---|---|---|
| FR-100 | Explicit, opt-in `--fetch` to refresh remote-tracking refs before analysis. | Future |
| FR-101 | GitHub integration: pull request state for branches. | Future |
| FR-102 | Integrations for Codex, Cursor, VS Code and other agents. | Future |
| FR-103 | Multi-agent coordination: shared awareness of which agent/session is working on which branch or files. | Future |
| FR-104 | Optional AI-generated summaries of recent activity (opt-in, provider-configurable). | Future |
| FR-105 | Repository health analytics over time (branch churn, staleness trends). | Future |
| FR-106 | Squash-merge and rebase-merge detection (patch-ID based). | Future |
| FR-107 | Any Git-state-modifying operation, under the authorization model in [SECURITY.md §14](SECURITY.md#14-future-state-modifying-features). | Future |

### 10.9 Local web dashboard

Decision record: [ADR-0006](docs/decisions/0006-local-web-dashboard.md). Security requirements: SEC-016 – SEC-021.

| ID | Requirement | Priority |
|---|---|---|
| FR-070 | `reposense dashboard [paths...]` starts a local HTTP server bound to the loopback interface, serving the dashboard and its API for the repositories containing the given paths (default: the working directory), and prints the URL. | MVP |
| FR-071 | Overview page: repository summary (name, current branch, default branch, current commit, last scan time), health metrics (local branches, ahead, behind, diverged, stale, modified and untracked files), branch synchronization against the base ref with click-through to branch detail, recent commits, working-tree summary, and findings with severity and explanation. | MVP |
| FR-072 | Branches page: searchable branch list with status filters (synchronized, ahead, behind, diverged, unrelated, stale, gone, no upstream), ahead/behind against upstream and base ref, last commit date, and a branch detail view with a read-only comparison against the default branch. | MVP |
| FR-073 | Commits page: commit history for a selectable branch or all local branches and time window, showing author, subject, date and changed-file counts, with a commit detail view listing changed files and line statistics. Never shows diffs or file contents. | MVP |
| FR-074 | Changes page: working-tree changes grouped as staged, modified (unstaged), untracked, deleted and conflicted, with paths and line statistics. Never shows file contents. | MVP |
| FR-075 | Sessions page: recorded scans for the worktree with date, session source, trigger, branch and commit, and the differences from the previous recorded scan (refs added, deleted, advanced, rewritten; HEAD and working-tree changes). Resumed Claude sessions are labelled from the recorded trigger. | MVP |
| FR-076 | Settings page: effective analysis configuration and default-branch detection (source and confidence), read-only; per-dashboard scan preferences (stale threshold, branch cap, recent commits) applied to subsequent dashboard scans without being persisted; theme preference stored in the browser. | MVP |
| FR-077 | The user can trigger a new scan from the dashboard. Each dashboard scan is recorded as part of one `dashboard` session per server run (unless recording is disabled). | MVP |
| FR-078 | All dashboard data comes from the shared core through the dashboard API. The frontend performs no Git analysis and never receives file contents or diffs. | MVP |
| FR-079 | The repository selector lists only the repositories the server was started for; the API identifies them by opaque IDs and never accepts filesystem paths. | MVP |

## 11. Non-Functional Requirements

| ID | Requirement | Priority |
|---|---|---|
| NFR-001 | `reposense scan` completes in ≤ 2 s p95 on the "medium" reference repository (see [TESTING.md §9](TESTING.md#9-performance-testing)) on a typical developer laptop. | MVP |
| NFR-002 | The SessionStart hook completes within its time budget (default 5 s total) and returns partial output rather than exceeding it. | MVP |
| NFR-003 | Supported platforms: Windows 10/11 (native), macOS 13+, Linux (glibc, x64/arm64). WSL is treated as Linux. | MVP |
| NFR-004 | Supported Node.js: active and maintenance LTS lines at release time; minimum Node.js 22 (see [TECHNICAL_SPEC.md §1](TECHNICAL_SPEC.md#1-supported-nodejs-version-policy)). | MVP |
| NFR-005 | Supported Git: 2.30 or newer. Newer-only features are capability-detected with fallbacks. | MVP |
| NFR-006 | No network access during any MVP command. | MVP |
| NFR-007 | Deterministic output: identical repository state produces identical reports apart from timestamps, durations and IDs. | MVP |
| NFR-008 | Bounded resource use: every list in a report has a cap; memory does not grow with history length. | MVP |
| NFR-009 | Test coverage ≥ 85 % lines for `src/git`, `src/analyzers`, `src/core` and `src/session`. | MVP |
| NFR-010 | JSON schema compatibility: within a major `schemaVersion`, changes are additive only. | MVP |
| NFR-011 | Diagnostic logs go to stderr only; stdout carries only the requested report. | MVP |
| NFR-012 | Runtime dependencies are limited to those approved in [TECHNICAL_SPEC.md §4](TECHNICAL_SPEC.md#4-dependency-responsibilities); additions require a recorded decision. | MVP |
| NFR-013 | The core library is usable without Claude Code installed. | MVP |

## 12. Security Requirements (summary)

Full definitions, rationale and verification are in [SECURITY.md](SECURITY.md).

| ID | Requirement |
|---|---|
| SEC-001 | Never modify Git state (refs, index, working tree, config, stash, objects via commands that rewrite history). |
| SEC-002 | Execute Git without a shell, with arguments passed as an array. |
| SEC-003 | All Git invocations pass through one runner that enforces a subcommand allowlist. |
| SEC-004 | Validate all user input (refs, paths, durations, numbers) before use. |
| SEC-005 | Neutralize repository-configured command execution (`core.fsmonitor`, external diff, textconv, pager). |
| SEC-006 | Strip credentials from remote URLs and redact secret-like strings from output and storage. |
| SEC-007 | Never store file contents, diffs, or author email addresses. |
| SEC-008 | Create the data directory and database with owner-only permissions where the platform supports it. |
| SEC-009 | No network access and no telemetry. |
| SEC-010 | Treat repository-derived text as untrusted: strip terminal control sequences and delimit it in agent context. |
| SEC-011 | Integration installers act only on explicit command, back up and write atomically, and touch only RepoSense-owned entries. |
| SEC-012 | Never log or store environment variables; pass a minimal, controlled environment to Git. |
| SEC-013 | Contain all file access within the discovered repository and RepoSense's own directories; do not follow symlinks out of them. |
| SEC-014 | Dependencies are pinned via lockfile and audited in CI. |
| SEC-015 | Any future state-modifying capability requires explicit per-action authorization. |
| SEC-016 | The dashboard server binds only to the loopback interface; there is no option to listen on other interfaces. |
| SEC-017 | Every dashboard API request requires a per-run random token; the token is never sent to the server in a URL. |
| SEC-018 | The dashboard rejects requests whose `Host` is not the loopback address and port it serves, and requests from any other `Origin`; it sends no CORS headers. |
| SEC-019 | The dashboard API is read-only: it accepts no filesystem paths, Git arguments or commands; all parameters are validated with the CLI's Zod schemas; unknown parameters are rejected. |
| SEC-020 | Dashboard-triggered scans are rate-limited (one in flight per repository, minimum interval between scans). |
| SEC-021 | Dashboard responses carry a restrictive Content Security Policy and related headers; static files are served from a fixed set determined at startup. |

## 13. User Experience Requirements

| ID | Requirement |
|---|---|
| UX-001 | Reports lead with a one-glance summary (repository, HEAD, default branch, working tree, top findings) before detail. |
| UX-002 | Every finding states what was observed, why it matters, and (where applicable) a suggested read-only command to learn more. |
| UX-003 | Any statement about remote state says it is based on local remote-tracking refs and shows when they were last updated. RepoSense never says "up to date with the remote" without that qualification. |
| UX-004 | Color is never the only carrier of meaning. Color is disabled when stdout is not a TTY, when `NO_COLOR` is set, or with `--no-color`. |
| UX-005 | Errors state what failed, the likely cause and a fix, and use documented exit codes. |
| UX-006 | Claude-format output fits within a configurable character budget (default 4,000) by dropping lower-priority detail first, and says when it truncated. |
| UX-007 | Terminology is consistent across all outputs and documents (see the [Glossary](#appendix-a-glossary)). |
| UX-008 | Suggested commands are inspection commands. When a state-changing action is relevant (for example `git fetch`), it is presented as an action for the user to decide on, never run automatically. |
| UX-009 | Unknown or undeterminable values are shown as unknown, never guessed. |
| UX-010 | The dashboard is keyboard-navigable, uses text and icons in addition to color for status, offers dark (default) and light themes, shows loading, empty and error states for every data view, and remains usable down to a 375 px wide viewport. |

## 14. MVP Scope

**In scope for v0.1.0:**

- Commands: `scan`, `status`, `branches`, `compare`, `history`, `since-last-session`, `dashboard`, `install claude`, `uninstall claude`, and the internal `hook claude-session-start`.
- The local, read-only web dashboard (§10.9).
- Output formats: terminal, JSON, Markdown, Claude.
- All requirements marked **MVP** in sections 10–13.
- SQLite session storage with migrations and retention.
- Claude Code SessionStart hook and `/reposense` skill.
- Windows, macOS and Linux support.

**Out of scope for v0.1.0:** everything marked **Future**, plus all non-goals in section 8.

## 15. Future Functionality

Listed in priority order; sequencing is in [ROADMAP.md](ROADMAP.md).

1. Opt-in fetch (FR-100) and improved remote freshness reporting.
2. Squash/rebase-merge detection (FR-106).
3. GitHub integration (FR-101).
4. Codex, Cursor and VS Code integrations (FR-102).
5. Multi-agent coordination (FR-103).
6. Merge-conflict prediction (FR-026).
7. Optional AI-generated insights (FR-104).
8. Repository health analytics (FR-105).

## 16. User Stories

| ID | Story | Requirements |
|---|---|---|
| US-001 | As a developer, I want to run one command and see my repository's state so that I don't have to run and interpret several Git commands. | FR-001–FR-007, FR-040 |
| US-002 | As a developer, I want to know which of my branches are behind or diverged from `main` so that I can rebase or merge before starting work. | FR-010–FR-012 |
| US-003 | As a maintainer, I want to see stale branches and branches whose upstream is gone so that I can clean up. | FR-013, FR-014 |
| US-004 | As a developer, I want to compare my branch with `main` so that I can see what I would be merging. | FR-015, FR-023 |
| US-005 | As a developer, I want to see what happened in the last week so that I can catch up. | FR-020–FR-022 |
| US-006 | As a developer returning after a break, I want to see what changed since my last session. | FR-030–FR-034 |
| US-007 | As a Claude Code user, I want Claude to receive repository context automatically at session start. | FR-050, FR-051, FR-055 |
| US-008 | As a Claude Code user, I want to type `/reposense` to get deeper analysis on demand. | FR-052 |
| US-009 | As a Claude Code user, I want to install and remove the integration without breaking my existing settings. | FR-053, FR-054 |
| US-010 | As a script author, I want stable JSON output so that I can build automation on RepoSense. | FR-041, NFR-010 |
| US-011 | As a security-conscious user, I want assurance that RepoSense never changes my repository. | SEC-001–SEC-005 |
| US-012 | As a multi-agent user, I want to be warned when my branch touches files other branches or worktrees are also changing. | FR-017, FR-025 |
| US-013 | As a developer, I want to explore branch synchronization, commits and working-tree changes visually in my browser, without risk to my repository or exposure to the network. | FR-070 – FR-079, SEC-016 – SEC-021 |

## 17. Acceptance Criteria

Acceptance criteria are written against the synthetic repository scenarios defined in [TESTING.md §5](TESTING.md#5-synthetic-repository-scenarios) (`S-xx`). Every MVP requirement has at least one criterion. "Report" means the JSON report unless stated otherwise; the same data must appear in the other formats.

| ID | Requirement(s) | Criterion |
|---|---|---|
| AC-001 | FR-001 | Given a nested subdirectory of a worktree, `scan` reports the worktree root, `gitDir` and `commonDir` as canonical absolute paths. Given a directory outside any repository (S-16), the command exits with code 3 and the message names the directory. Given a bare repository, it exits with code 3 and explains bare repositories are unsupported. |
| AC-002 | FR-002 | S-01: `head.branch` equals the checked-out branch. S-10: `head.detached` is `true`, `head.branch` is `null`, `head.oid` is the full commit ID. S-11: `head.unborn` is `true` and the scan succeeds with zero commits. |
| AC-003 | FR-003 | When `refs/remotes/origin/HEAD` exists, `defaultBranch.source` is `remote-head` and `confidence` is `high`. With no remote and a local `main`, `source` is `conventional-name` and `confidence` is `medium`. With no candidate, `defaultBranch.name` is `null` and finding `DEFAULT_BRANCH_UNKNOWN` is present. A configured override always wins with `source` `config`. |
| AC-004 | FR-004, FR-024 | S-02/S-03/S-04: counts of staged, unstaged, untracked, deleted, renamed and conflicted paths equal those reported by `git status --porcelain=v2`. File lists are truncated at the configured cap and `truncated: true` is set when truncation occurred. Staged and unstaged line stats match `git diff --cached --numstat` and `git diff --numstat`. |
| AC-005 | FR-005 | S-12: `operation.state` is `merge` and conflicted paths are listed. S-13: `operation.state` is `rebase`. Cherry-pick, revert and bisect are each detected in dedicated tests. |
| AC-006 | FR-006, FR-017 | S-14: all worktrees are listed with their branches; a branch checked out in another worktree has `checkedOutIn` set to that worktree's path and finding `BRANCH_CHECKED_OUT_ELSEWHERE` when relevant. |
| AC-007 | FR-007, UX-003 | A remote URL `https://user:token@host/repo.git` is reported as `https://host/repo.git`. `lastFetchAt` reflects the modification time of `FETCH_HEAD`, or is `null` with state `unknown` when absent. All formats qualify remote comparisons with the last-fetch time. |
| AC-008 | FR-010, FR-011, FR-012 | S-05/S-06/S-07: counts equal `git rev-list --left-right --count` for the same refs, and status is `ahead`, `behind`, `diverged` respectively; equal refs yield `synchronized`. |
| AC-009 | FR-013 | A branch whose tip committer date is 31 days old (default threshold 30) is `stale: true`; at 29 days it is `false`. The threshold is configurable. |
| AC-010 | FR-014 | S-08: a branch without upstream has `upstream.state` `none`. S-09: a branch whose upstream ref was deleted and pruned has `upstream.state` `gone` and finding `UPSTREAM_GONE`. |
| AC-011 | FR-015, FR-023 | `compare main` reports ahead/behind, the merge-base commit, commits unique to each side (capped, with `truncated`), and changed files equal to `git diff --name-status main...HEAD`. An invalid ref exits with code 2 and names the ref. |
| AC-012 | FR-016 | A branch fully contained in the default branch has `mergedIntoDefault: true`; a squash-merged branch is reported as not merged, and the documentation of this limitation is linked from the finding text. |
| AC-013 | FR-018 | A branch created with `git checkout --orphan` and committed has base status `unrelated` and no merge base. |
| AC-014 | FR-019, NFR-008 | With 120 local branches and default limit 50, the 50 most recently committed branches are analyzed, `branchesSkipped` is 70, and the current branch and default branch are always included. |
| AC-015 | FR-020, FR-021, FR-022 | `history --since 7d` lists exactly the commits whose committer date is within 7 days, newest first, capped by `--max-count`. With `--all`, commits reachable from several branches appear once. With `--stat`, per-file statistics match `git show --numstat`. |
| AC-016 | FR-025 | When the current branch and another local branch both modify `src/a.ts` since their merge bases with the default branch, finding `FILE_OVERLAP` names the file and the other branch. (MVP-should.) |
| AC-017 | FR-030, FR-031 | After a recorded `scan`, the database holds one scan row linked to a session and the repository/worktree, plus one `scan_refs` row per analyzed ref. `--no-record` writes nothing. No file contents or emails are stored (verified by schema review and a test that greps the database file). |
| AC-018 | FR-032, FR-033 | S-17: after adding two commits to `main`, creating branch `b`, deleting branch `c`, force-rewriting branch `d` and merging `e`, `since-last-session` reports exactly: `main` advanced by 2, `b` added, `c` deleted, `d` rewritten, `e` newly merged into default. |
| AC-019 | FR-034 | With no prior scan, `since-last-session` exits 0 and states that no baseline exists. When a baseline commit is unreachable, the affected branch is reported as `rewritten` with `newCommits: null` and an explanatory note. A database with a newer schema version than supported causes session features to be skipped with a warning; the scan still succeeds. |
| AC-020 | FR-035 | With retention of 90 days and 200 scans per worktree, older scans are deleted after a recorded scan, and the baseline for the current comparison is never deleted. |
| AC-021 | FR-040, UX-004 | Terminal output contains no ANSI escape codes when piped or when `NO_COLOR` is set. Status words (`ahead`, `behind`, …) are always printed as text. |
| AC-022 | FR-041, NFR-010 | Every JSON report validates against the published schema for its `schemaVersion`. A contract test fails if a field is removed or its type changes without a major version bump. |
| AC-023 | FR-042 | Markdown output renders the same sections as terminal output and passes a Markdown lint check. |
| AC-024 | FR-043, UX-006, SEC-010 | Claude-format output is wrapped in a delimited block that labels repository text as data, contains no control characters, and never exceeds the configured budget; when truncated it says so. |
| AC-025 | FR-044, UX-002 | Every finding has `code`, `severity`, `message`; codes come only from the catalog in [DATA_MODEL.md §7](DATA_MODEL.md#7-risk-findings). No suggested command is a state-changing Git command unless it is explicitly labelled as a user action. |
| AC-026 | FR-050, FR-051 | Given valid SessionStart JSON on stdin with `cwd` inside a repository, `reposense hook claude-session-start` prints a single JSON object with the context in `hookSpecificOutput.additionalContext` and exits 0 (protocol subject to the verification items in [CLAUDE_INTEGRATION.md](docs/CLAUDE_INTEGRATION.md)). |
| AC-027 | FR-055, NFR-002 | With Git artificially delayed beyond the budget, the hook exits 0 within budget + 500 ms and outputs a partial report marked incomplete. With `cwd` outside a repository, invalid stdin, an unwritable database, or `REPOSENSE_DISABLE=1`, the hook exits 0 and never writes to stderr in a way that blocks the session. |
| AC-028 | FR-052 | After installation, the skill file exists at the expected location with valid frontmatter; a test validates the template's frontmatter and that every command it references exists in the CLI. |
| AC-029 | FR-053, SEC-011 | Installing into a settings file with existing unrelated hooks preserves them byte-for-byte in semantics (deep-equal JSON); a backup is created; `--dry-run` writes nothing and prints the planned change; installing twice is idempotent. Invalid JSON in the settings file aborts with exit code 6 and no write. |
| AC-030 | FR-054 | Uninstall removes only entries whose command matches the RepoSense hook command and only skill files whose hash matches the installed manifest; modified skill files are left in place with a warning. |
| AC-031 | FR-060 | Precedence CLI flag > environment variable > repository config > user config > default is verified for at least one numeric and one string option. Invalid config produces exit code 2 with the file and key named. |
| AC-032 | SEC-001 | For every scenario in the test matrix, the read-only guard test shows no change to refs, `HEAD`, index, config, stash or working-tree files before vs. after each command except `install`/`uninstall`. |
| AC-033 | NFR-001, NFR-002 | Performance benchmarks in CI meet the budgets in [TESTING.md §9](TESTING.md#9-performance-testing) on Linux; Windows and macOS results are recorded and must stay within 2× of the Linux budget. |
| AC-034 | NFR-006, SEC-009 | Tests run all commands with networking disabled for the Git subprocess (no remote access possible) and with a remote pointing to an unreachable host; all commands succeed without attempting a connection. |
| AC-035 | NFR-003, NFR-004, NFR-005 | The full test suite passes in CI on Windows, macOS and Linux, on every supported Node.js LTS line, and on Linux with Git 2.30.x. With Git older than 2.30, commands exit 4 naming the found version. With Git ≥ 2.41 and with Git 2.30, base ahead/behind counts are identical (capability fallback). |
| AC-036 | NFR-007 | Running `scan --json` twice on an unchanged repository yields documents that are identical after removing `generatedAt`, `durationMs`, `scanId`, `repository.id` and session fields; all arrays have a documented sort order. |
| AC-037 | NFR-009 | CI fails when line coverage of `src/git`, `src/analyzers`, `src/core` or `src/session` drops below 85 %. |
| AC-038 | NFR-011 | For every command with `--verbose` and `--debug`, stdout parses as the selected format (JSON validates) and all log lines appear on stderr only. |
| AC-039 | NFR-012 | A CI check compares `dependencies` in `package.json` with the approved list in [TECHNICAL_SPEC.md §4](TECHNICAL_SPEC.md#4-dependency-responsibilities) and fails on any addition. |
| AC-040 | NFR-013 | A test imports the core library (`scanRepository`) without Claude Code installed and without importing `src/integrations`; the lint boundary rule fails if `src/core`, `src/session`, `src/analyzers`, `src/git`, `src/storage`, `src/formatters`, `src/config` or `src/schemas` import `src/cli` or `src/integrations`. |
| AC-041 | UX-001 | Terminal and Markdown `scan` output start with the summary block (repository, HEAD, default branch, remote data, operation, working tree) followed by findings, before branch and commit detail (snapshot tests). |
| AC-042 | UX-005 | Every error code in [TECHNICAL_SPEC.md §10](TECHNICAL_SPEC.md#10-error-handling) has a CLI test asserting its exit code, a message naming the failing input, and a `hint` line. |
| AC-043 | UX-007, UX-009 | Formatter tests assert that status and freshness words come only from the vocabulary in [docs/BRANCH_ANALYSIS.md](docs/BRANCH_ANALYSIS.md); undeterminable values (default branch, fetch time, counts after timeout) render as "unknown", never as a guessed value or `0`. |
| AC-044 | UX-008 | Every finding's `suggestion.command` is either a RepoSense command, a read-only Git command, or has `kind: "user-action"`; a test checks suggestions against the Git allowlist and the user-action list. |
| AC-045 | FR-070, SEC-016 | `reposense dashboard` listens on 127.0.0.1 only (verified by the bound address), prints a URL of the form `http://127.0.0.1:<port>/#token=<token>`, and serves the dashboard there. Outside a repository it exits 3 like other commands. |
| AC-046 | SEC-017 | An `/api` request without the token, or with a wrong token, receives 401 and no repository data. Static assets contain no repository data. |
| AC-047 | SEC-018 | A request with `Host: evil.example` (DNS rebinding) or `Origin: https://evil.example` receives 403; no response carries `Access-Control-Allow-Origin`. |
| AC-048 | SEC-019, FR-079 | Requests with a filesystem path, an unknown repository ID, an unknown query parameter, or an invalid ref receive 400/404 with an error code; no route spawns a Git subcommand outside the allowlist. |
| AC-049 | SEC-020 | A second `POST /api/scan` for the same repository within the minimum interval, or while a scan is running, receives 429. |
| AC-050 | SEC-021 | Every response carries `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and `X-Frame-Options: DENY`; a path traversal attempt such as `/../package.json` returns the dashboard page or 404, never a file outside the bundle. |
| AC-051 | FR-071, FR-078 | Against a synthetic repository, the Overview API data and the rendered page show the same current branch, default branch, branch counts per status and working-tree counts as `reposense scan --json` for that repository. |
| AC-052 | FR-072 | Filtering the branch list by a status shows exactly the branches with that status; searching narrows by name; the detail view shows ahead/behind and the comparison returned by `compare` for that branch. |
| AC-053 | FR-073, FR-074 | The Commits page lists the commits returned by the history use case for the selected ref and window; the commit detail lists files and line statistics only. The Changes page groups files exactly as the working-tree report does. |
| AC-054 | FR-075, FR-077 | After two dashboard scans with a commit in between, the Sessions page lists both scans under one `dashboard` session and shows the advanced ref. |
| AC-055 | FR-076 | Changing the stale threshold in Settings and rescanning changes which branches are marked stale; the value is not written to any configuration file. |
| AC-056 | UX-010 | Component tests cover loading, empty and error states for each page; status badges contain text labels; the layout renders without horizontal page overflow at 375 px. |

## 18. Success Metrics

RepoSense collects no telemetry (SEC-009). Metrics are measured from the test suite, benchmarks, and public project signals.

| Metric | Target for v0.1.0 | Source |
|---|---|---|
| Correctness against Git ground truth across the test matrix | 100 % of scenarios | [TESTING.md](TESTING.md) |
| Read-only guard violations | 0 | Read-only regression suite |
| `scan` latency, medium reference repository | ≤ 2 s p95 | Benchmarks |
| Hook completes within budget | 100 % of benchmark runs | Benchmarks |
| Cross-platform CI pass rate | 100 % on Windows, macOS, Linux | CI |
| Installer preserves existing settings | 100 % of fixture settings files | Installer tests |
| Post-release: issues labelled `incorrect-analysis` | Triaged within 7 days | GitHub issues |
| Post-release: adoption | Tracked via npm downloads and GitHub stars; no target set | Public data |

## 19. Risks and Assumptions

### 19.1 Risks

| ID | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R-1 | Claude Code hook protocol differs from our understanding or changes. | Medium | High | Verification checklist in [CLAUDE_INTEGRATION.md](docs/CLAUDE_INTEGRATION.md); protocol isolated in `src/integrations/claude`; contract tests on fixtures. |
| R-2 | Hook latency degrades session start on large repositories. | Medium | High | Time budget, branch caps, partial output (FR-055). |
| R-3 | Users trust "in sync" claims about remotes that were never fetched. | High | Medium | UX-003 wording; freshness findings. |
| R-4 | Malicious repository configuration executes code during scans. | Low | High | SEC-005 hardening; tests with hostile config. |
| R-5 | Repository text injected into agent context acts as a prompt injection. | Medium | Medium | SEC-010 delimiting and sanitizing; skill guidance. |
| R-6 | `node:sqlite` unavailable or changed on a Node.js line (it is still marked experimental). | Low | Medium | Session features degrade gracefully (FR-034); see [DECISIONS.md, OQ-07](DECISIONS.md#open-technical-questions). |
| R-7 | Spawning many Git processes is slow on Windows. | Medium | Medium | Batch queries via `for-each-ref` and capability-detected atoms ([BRANCH_ANALYSIS.md §5](docs/BRANCH_ANALYSIS.md#5-computing-ahead-and-behind)). |
| R-8 | Default-branch detection is wrong for unconventional repositories. | Medium | Medium | Report source and confidence; config override. |
| R-9 | Scope creep into a Git client. | Medium | High | Non-goals; ADR-0005. |

### 19.2 Assumptions

- A-1: Users have Git ≥ 2.30 on `PATH` (or configured via `REPOSENSE_GIT_PATH`).
- A-2: Users have Node.js ≥ 22 for npm installation.
- A-3: Claude Code supports command hooks for `SessionStart` that can add context, and user-level skills invoked as `/name` (to be verified, see [CLAUDE_INTEGRATION.md §10](docs/CLAUDE_INTEGRATION.md#10-verification-checklist)).
- A-4: Users accept that remote information is only as fresh as their last fetch.
- A-5: Most target repositories have fewer than 500 local branches and 1 million commits.

## 20. Dependencies

| Dependency | Type | Notes |
|---|---|---|
| Git CLI ≥ 2.30 | External runtime | Source of truth ([ADR-0002](docs/decisions/0002-git-cli-as-source-of-truth.md)). |
| Node.js ≥ 22 | External runtime | [ADR-0001](docs/decisions/0001-typescript-and-nodejs.md). |
| Commander.js | Library | CLI parsing. |
| Execa | Library | Git subprocess execution. |
| Zod | Library | Validation and schemas. |
| `node:sqlite` | Node.js built-in | Session storage (ADR-0007). |
| Vitest | Dev library | Tests. |
| Claude Code | External product | Integration target; hook and skill formats owned by Anthropic. |

## 21. Release Criteria (v0.1.0)

v0.1.0 may be released when **all** of the following hold:

1. Every MVP requirement (FR, NFR, SEC, UX) is implemented and every acceptance criterion in section 17 passes in CI, except those for MVP-should requirements, which may be deferred with a CHANGELOG note.
2. The read-only guard suite passes on Windows, macOS and Linux.
3. Performance budgets (NFR-001, NFR-002) are met.
4. All items in the [CLAUDE_INTEGRATION.md verification checklist](docs/CLAUDE_INTEGRATION.md#10-verification-checklist) are verified against the current official Claude Code documentation and a real Claude Code installation.
5. Documentation reflects implemented behavior: "Planned" labels are removed only for implemented features, and [CHANGELOG.md](CHANGELOG.md) lists the release.
6. `npm audit` reports no high or critical vulnerabilities in runtime dependencies.
7. The package installs and runs from the npm tarball on all three platforms (smoke test).

---

## Appendix A: Glossary

| Term | Definition |
|---|---|
| Repository | A Git repository, identified by its common Git directory. May have several worktrees. |
| Worktree | A working directory attached to a repository (the main worktree or one added with `git worktree add`). |
| HEAD | The commit or branch currently checked out in a worktree. |
| Default branch | The repository's primary integration branch (often `main`), determined as in [BRANCH_ANALYSIS.md §3](docs/BRANCH_ANALYSIS.md#3-default-branch-detection). |
| Base ref | The ref that branches are compared against for "vs. default" metrics (usually the remote-tracking ref of the default branch). |
| Upstream | The branch a local branch is configured to track (`branch.<name>.merge` + `remote`). |
| Remote-tracking ref | A local copy of a remote branch (`refs/remotes/<remote>/<branch>`), updated only by fetch/pull/push. |
| Remote freshness | How recently remote-tracking refs were updated; never equivalent to the remote's actual state. |
| Scan | One execution of RepoSense's analysis that produces a report. |
| Recorded scan | A scan whose snapshot was stored in the database. |
| Session | A period of work with a stable identity (e.g. one Claude Code session); see [SESSION_TRACKING.md](docs/SESSION_TRACKING.md). |
| Baseline | The recorded scan a session comparison is made against. |
| Finding | A coded observation with a severity, e.g. `BRANCH_BEHIND_DEFAULT`. |
| Report | The structured result of a command, rendered in a chosen format. |

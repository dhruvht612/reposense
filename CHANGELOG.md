# Changelog

All notable changes to RepoSense will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0.0, minor versions may contain breaking changes; they will be called out explicitly.

## [Unreleased]

## [0.1.0] - 2026-12-08

First release. Install it as a Claude Code plugin (`/plugin marketplace add dhruvht612/reposense`) or as a CLI from the release package (`npm install -g <release .tgz URL>`); it is not on the npm registry yet. See [docs/INSTALLATION.md](docs/INSTALLATION.md).

### Added

- Documentation foundation (Phase 0): product requirements ([PRD.md](PRD.md)), architecture ([ARCHITECTURE.md](ARCHITECTURE.md)), technical specification ([TECHNICAL_SPEC.md](TECHNICAL_SPEC.md)), data model ([DATA_MODEL.md](DATA_MODEL.md)), security model ([SECURITY.md](SECURITY.md)), testing strategy ([TESTING.md](TESTING.md)), roadmap ([ROADMAP.md](ROADMAP.md)), agent instructions ([AGENTS.md](AGENTS.md)), contributing guide ([CONTRIBUTING.md](CONTRIBUTING.md)), decision index and ADRs 0001–0005 ([DECISIONS.md](DECISIONS.md)), and user/integration guides in [docs/](docs/).
- Git intelligence core (`src/analyzers/`, `src/git/`): repository discovery, default-branch detection, branch synchronization, working-tree status, recent history, and derived findings. Every Git invocation goes through the read-only allowlist.
- CLI (`src/cli/`): `scan`, `status`, `branches`, `compare`, `history`, and `since-last-session`, with terminal, JSON, Markdown and Claude output formats.
- Local web dashboard (`src/dashboard/`, `web/`): `reposense dashboard` serves a loopback-only UI with a one-time token, read-only JSON APIs, and pages for overview, branches, history, changes, and recorded sessions.
- Session foundation (`src/session/`, `src/storage/`): SQLite storage with the initial migration, session identity/baseline selection, scan recording (`scan --no-record` disables it), conservative session diffing, and `since-last-session`. Session comparison uses Git ancestry when available and otherwise reports changed refs conservatively.
- Zod schemas and report contracts (`src/schemas/`) shared by every command and formatter.
- Synthetic-repository integration tests for the Git runner and `scan`, plus parser/input unit tests.
- Claude Code integration (`src/integrations/claude/`): `reposense install claude` and `reposense uninstall claude` with `--scope user|project`, `--dry-run`, `--yes`, `--no-hook` and `--no-skill`. The installer merges into existing `settings.json` without touching other keys, refuses symlinked targets, backs up before writing, writes atomically, keeps indentation and line endings, records a manifest, and never overwrites a `SKILL.md` it did not install. Uninstall removes only what the manifest says RepoSense added.
- Hardened `hook claude-session-start`: a total time budget (`hook.budgetMs`, default 5000 ms) and a per-command Git timeout (`hook.commandTimeoutMs`, default 3000 ms); `startup`/`resume`/`clear`/`compact` handling; scans recorded against the Claude session (`clear` starts a new RepoSense session, `compact` records nothing); `REPOSENSE_NO_RECORD`; and `REPOSENSE_SESSION_ID` exported through `CLAUDE_ENV_FILE` when it is provided. It stays silent outside repositories and on invalid input. The Claude Code protocol details are still marked [VERIFY].
- Claude Code plugin ([ADR-0008](docs/decisions/0008-claude-code-plugin-distribution.md)). Install it with `/plugin marketplace add dhruvht612/reposense` and `/plugin install reposense@reposense`. The plugin adds the SessionStart hook and the `/reposense:reposense` skill without npm or `settings.json` edits, and serves the dashboard from the plugin. `/plugin` offers `enabled`, `budget_ms` and `max_chars` options. The plugin is a single committed bundle (`plugin/dist/reposense.mjs`, built with `npm run build:plugin`). It declares no network hosts and passes `claude plugin validate --strict`. `reposense install claude` refuses to run from the plugin, so the hook can't be added twice.
- The `/reposense` skill lists `reposense dashboard`, for use only when the user asks for it.
- `since-last-session` raises a `HISTORY_REWRITTEN` warning for each ref rewritten since the baseline (force-push, rebase, reset).
- Performance benchmarks (`npm run bench`, AC-033) on generated reference repositories, run in CI on Linux, macOS and Windows.

### Deferred

- The `FILE_OVERLAP` finding (FR-025, AC-016) is MVP-should and is not in v0.1.0.
- Terminal color (FR-040) and a published JSON Schema file for the JSON output (FR-041) move to the next release. JSON output already carries `schemaVersion` and is validated against the internal schema.
- The Claude Code plugin is verified in real sessions on Windows; macOS and Linux checks follow after the release.

### Fixed

- `since-last-session` and the hook's "since last session" section classify changed refs with Git ancestry. A ref is reported as advanced (with a commit count) or rewritten. A deleted branch already contained in the default branch is marked merged. Newly merged branches and the default branch's progress are reported. A baseline commit that no longer exists is reported as rewritten with a note. Previously every changed ref showed as "rewritten".
- Stored scans are pruned after each recorded scan (FR-035): 90 days and 200 per worktree by default. The baseline in use and the latest scan of a recent Claude session are kept.
- Every fatal error now prints a `hint:` line (UX-005). An invalid option or argument value (for example `--max-branches abc` or `compare a..b`) is reported as `E_INVALID_INPUT` instead of `E_USAGE`; the exit code stays 2.
- Claude-format output listed user actions such as `git pull` and `git fetch` under "Suggested read-only checks". That section now lists only read-only checks (AC-025).
- Dashboard: unknown query parameters are rejected with 400 (SEC-019); malformed queries and scan bodies return 400 instead of 500; every scan of one server run joins one `dashboard` session (FR-077); and the Sessions page classifies changed refs with Git ancestry, so an advanced branch is no longer shown as rewritten (FR-075).
- The npm `bin` (`dist/cli/index.js`) now starts with a `#!/usr/bin/env node` line, so an npm-installed `reposense` runs on macOS and Linux. CI installs the packed tarball and runs it on every OS; `npm pack` rebuilds `dist` first (`prepack`).
- `--help` and `--version` no longer print a stray `reposense: error:` line, and usage errors are reported once instead of twice.
- The `/reposense` skill now pre-approves commands with the documented `allowed-tools: Bash(reposense *)`, replacing the undocumented `Bash(reposense:*)`. Re-running `reposense install claude` updates an unmodified installed skill.
- Session comparison read stored scans with their raw SQLite column names (`started_at`, `ref_name`) instead of the camelCase fields the code expects. As a result, `since-last-session`, the hook's "since last session" section, and the dashboard's sessions page showed the baseline as "unknown" and reported every branch as both added and deleted. `--scan <id>` was also always rejected. Every storage read now maps columns to camelCase.

### Changed

- Test coverage for the v0.1.0 acceptance criteria: analyzer, CLI, report-contract, dashboard API and dashboard component tests, a no-network test, and a check that every PRD acceptance criterion has a test. CI now enforces 85 % line coverage for `src/git`, `src/analyzers`, `src/core` and `src/session`, runs on Node.js 22 and 24, and adds a job with Git 2.30 (the minimum supported version).
- Session storage uses Node's built-in `node:sqlite` instead of `better-sqlite3` ([ADR-0007](docs/decisions/0007-node-sqlite-instead-of-better-sqlite3.md)). It needs no native build, and its experimental-feature warning is filtered. Runtime dependencies are now `commander`, `execa` and `zod`. Existing `reposense.db` files open unchanged.
- The minimum Node.js version is now **22.13** (was 22.12), the first 22.x release where `node:sqlite` works without a flag.
- README links the documentation suite and replaces Chalk with Node's built-in `util.styleText` in the technology stack.
- Documentation now reflects the implementation:
  - ROADMAP has a status snapshot per phase and a new recommended next step.
  - README, USER_GUIDE and INSTALLATION drop "Planned" labels for shipped features; the features that are still missing stay marked *planned* or *partial*.
  - Install-from-source instructions added.
  - The dashboard is documented in USER_GUIDE and CLI_REFERENCE.
  - Status lines updated in CLAUDE_INTEGRATION, SESSION_TRACKING, BRANCH_ANALYSIS, TROUBLESHOOTING and AGENTS.

<!--
Template for future releases:

## [0.1.0] - YYYY-MM-DD

### Added
### Changed
### Deprecated
### Removed
### Fixed
### Security

-->

[Unreleased]: https://github.com/dhruvht612/reposense/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/dhruvht612/reposense/releases/tag/v0.1.0


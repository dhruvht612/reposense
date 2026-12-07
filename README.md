# RepoSense

### Know your codebase before you change it.

RepoSense is a local-first Git intelligence tool that analyzes your repository's history, branch synchronization, working-tree changes, and development activity.

Designed for developers working with AI coding agents, RepoSense provides repository context before you start coding, helping you understand what's changed, what's out of sync, and what needs attention.

> **Project status: pre-release (v0.1.0-dev).** The Git core, all CLI commands, session tracking, the local web dashboard and the Claude Code integration (`install claude`, SessionStart hook, `/reposense` skill) are implemented. They run from source; no npm package is published yet. A few features listed below are still planned, and the Claude integration is verified on Windows only so far. Details: [ROADMAP.md § Status snapshot](ROADMAP.md#status-snapshot).

---

## Overview

Modern development workflows often involve multiple branches, contributors, worktrees, and AI coding agents working on the same codebase.

Keeping track of everything can become difficult.

- Which branches are behind `main`?
- What changes were made since my last session?
- Which commits haven't been merged?
- Are there branches containing unfinished work?
- What changed while I was working on another feature?
- Am I about to modify code that another agent has already changed?

RepoSense aims to answer these questions automatically — without ever modifying your repository.

## Features (v0.1.0)

Requirement IDs refer to [PRD.md](PRD.md). Everything is implemented unless marked *(planned)* or *(partial)*.

### Git Intelligence
- Automatic repository discovery (FR-001).
- Current branch and default branch detection, with the detection source shown (FR-002, FR-003).
- Ahead/behind synchronization against upstream and the default branch (FR-010–FR-012).
- Diverged, stale and unrelated ("orphaned") branch detection (FR-012, FR-013, FR-018).
- Missing and deleted ("gone") upstream detection (FR-014).

### Change Intelligence
- Staged, unstaged, untracked, deleted, renamed and conflicted file detection (FR-004).
- In-progress merge/rebase/cherry-pick/revert/bisect detection (FR-005).
- Recent commit history and file-level change summaries (FR-020–FR-022).
- Branch-to-branch comparisons (FR-015, FR-023).
- File-overlap warnings across branches and worktrees (FR-025) *(planned)*.

### Repository Awareness
- Changes since the previous session: new, deleted and changed branches (FR-032) *(partial: changed branches are not yet split into advanced and rewritten)*.
- Branches newly merged into the default branch (FR-033) *(planned)*.
- Findings with severities and suggested read-only next steps (FR-044).
- Honest remote freshness: every remote comparison states when you last fetched (UX-003).

### AI Coding Agent Integration
- Claude Code SessionStart hook for automatic context (FR-050, FR-051).
- `/reposense` skill for on-demand analysis (FR-052).
- Safe installer and uninstaller that preserve your settings (FR-053, FR-054).
- Machine-readable JSON and compact agent-friendly output (FR-041, FR-043).
- Agent-independent core for future integrations.

### Local Web Dashboard
- `reposense dashboard` serves a read-only UI on `127.0.0.1` with a one-time token: overview, branches, history, changes and recorded sessions (FR-070–FR-079, [ADR-0006](docs/decisions/0006-local-web-dashboard.md)).

### Local-First Architecture
- Works without an AI API key or network access.
- Git remains the source of truth.
- SQLite-based local session tracking, stored outside your repository.
- Never runs state-changing Git commands.
- No telemetry.

---

## How It Works

RepoSense uses a shared intelligence engine that analyzes your local Git repository with the Git CLI and generates structured reports.

```text
              Developer
                  |
                  v
          Claude Code Session
                  |
                  v
           RepoSense Hook
                  |
                  v
          RepoSense Core Engine
                  |
          +-------+-------+
          |       |       |
          v       v       v
        Git    Branch   History
        Scan   Analysis Analysis
          |       |       |
          +-------+-------+
                  |
                  v
          Repository Report
                  |
          +-------+-------+
          |               |
          v               v
      AI Context       SQLite
      Injection       Session Memory
```

The core engine operates independently of any AI coding assistant. Integrations consume its reports. Full design: [ARCHITECTURE.md](ARCHITECTURE.md).

---

## CLI Commands

| Command | Description |
|---|---|
| `reposense scan` | Generate a complete repository report |
| `reposense status` | Inspect working-tree changes and in-progress operations |
| `reposense branches` | Analyze branch synchronization |
| `reposense compare main` | Compare the current branch with `main` |
| `reposense history --since 7d` | Inspect recent development activity |
| `reposense since-last-session` | Identify changes since the previous session |
| `reposense scan --json` | Generate structured JSON |
| `reposense scan --format claude` | Generate AI-friendly context |
| `reposense scan --format markdown` | Generate a Markdown report |
| `reposense dashboard` | Open the local, read-only web dashboard |
| `reposense install claude` | Install the Claude Code hook and skill |
| `reposense uninstall claude` | Remove the Claude Code hook and skill |

Full reference: [docs/CLI_REFERENCE.md](docs/CLI_REFERENCE.md).

---

## Example Output

```text
RepoSense · acme-app                                         2026-12-06 10:15 UTC

HEAD            feature/auth @ 3f2a9c1  (tracks origin/feature/auth)
Default branch  main  (from origin/HEAD, high confidence)
Remote data     origin fetched 3 days ago (aging) — remote comparisons use local refs
Operation       none
Working tree    1 staged · 3 unstaged · 2 untracked · 0 conflicted

FINDINGS
  warning   feature/auth is 6 commits behind origin/main (and 4 ahead)
  warning   uncommitted changes: 1 staged, 3 unstaged files
  info      2 untracked files
  info      remote-tracking refs were last updated 3 days ago; `git fetch` refreshes them (your decision)

BRANCHES (5 of 5)                     upstream            vs origin/main
  * feature/auth                      ahead 2             diverged  +4 / -6
    feature/dashboard                 synchronized        ahead     +3 / -0   [worktree ../acme-dash]
    fix/token-refresh                 no upstream         ahead     +1 / -0
    experiment/ai                     gone                behind    +0 / -8   stale 41d
    main                              synchronized        synchronized

Suggested checks
  reposense compare main
  git log --oneline HEAD..origin/main
```

*Illustrative output of the terminal format ([TECHNICAL_SPEC.md §12.1](TECHNICAL_SPEC.md#121-terminal-format)).*

---

## Technology Stack

| Technology | Purpose |
|---|---|
| TypeScript | Core implementation |
| Node.js (≥ 22.13, LTS) | Runtime |
| Commander.js | CLI framework |
| Execa | Git subprocess execution (no shell) |
| Zod | Validation and report schemas |
| SQLite via built-in `node:sqlite` | Local session storage |
| `node:util` `styleText` | Terminal colors (replaces Chalk from earlier drafts) |
| Vitest | Automated testing |
| Git CLI (≥ 2.30) | Source of truth for all repository data |

---

## Project Structure

```text
reposense/
├── src/
│   ├── cli/              # Commander program and commands
│   ├── core/             # use cases, findings
│   ├── session/          # session identity and comparison
│   ├── analyzers/        # one module per repository question
│   ├── git/              # the only module that runs Git
│   ├── storage/          # the only module that uses SQLite
│   ├── config/
│   ├── formatters/       # terminal, json, markdown, claude
│   ├── dashboard/        # loopback HTTP server and read-only API
│   ├── integrations/
│   │   └── claude/       # hook, installer, embedded /reposense skill template
│   └── schemas/          # Zod schemas = types
├── web/                  # dashboard frontend (React, Vite, Tailwind)
├── tests/
├── docs/
├── package.json
└── tsconfig.json
```

---

## Installation

No npm package is published yet. Run it from source (requires Node.js ≥ 22.13 and Git ≥ 2.30):

```bash
git clone https://github.com/dhruvht612/reposense.git
cd reposense
npm ci
npm run build
npm link              # makes the `reposense` command available
reposense scan
reposense install claude --dry-run
```

Once published, it will be `npm install -g reposense` (package name to be confirmed). Details: [docs/INSTALLATION.md](docs/INSTALLATION.md). Development setup: [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Claude Code Integration

**As a Claude Code plugin** (no npm install, Node.js ≥ 22.13 on `PATH`). Run these in Claude Code:

```text
/plugin marketplace add dhruvht612/reposense
/plugin install reposense@reposense
```

Claude Code 2.1.275 or later also accepts the one-step form:

```text
/plugin install reposense --marketplace dhruvht612/reposense
```

The plugin's skill is `/reposense:reposense`. Configure it, or turn the session-start context off, from `/plugin` ([ADR-0008](docs/decisions/0008-claude-code-plugin-distribution.md)).

**From an npm or source install:** use `reposense install claude` (user scope) or `reposense install claude --scope project`. Don't use both methods, or the context appears twice. Add `--dry-run` to preview, and remove it with `reposense uninstall claude`. Verified in a real Claude Code session on Windows; macOS and Linux checks are still pending.

**1. Automatic startup scanning** — a `SessionStart` hook analyzes the repository and adds a concise, clearly delimited report to Claude's context.

**2. Manual repository analysis** — use the `/reposense` skill whenever you want a deeper investigation:

- `/reposense` — analyze the current repository.
- Ask which branches are behind main.
- Ask what changed since the previous session.
- Investigate why a particular branch diverged.
- Identify potentially unfinished development work.

Details, protocol notes and items pending verification: [docs/CLAUDE_INTEGRATION.md](docs/CLAUDE_INTEGRATION.md).

---

## Documentation

| Document | Purpose |
|---|---|
| [PRD.md](PRD.md) | Product requirements, MVP scope, acceptance criteria |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Components, boundaries, data flow, diagrams |
| [TECHNICAL_SPEC.md](TECHNICAL_SPEC.md) | Commands, Git execution, validation, output, configuration |
| [DATA_MODEL.md](DATA_MODEL.md) | Report model, SQLite schema, findings catalog |
| [SECURITY.md](SECURITY.md) | Read-only guarantees, threat model, privacy |
| [TESTING.md](TESTING.md) | Test strategy, scenarios, test matrix |
| [ROADMAP.md](ROADMAP.md) | Phases, deliverables, completion criteria |
| [AGENTS.md](AGENTS.md) | Instructions for AI coding agents |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Development workflow and conventions |
| [DECISIONS.md](DECISIONS.md) | ADR index and open technical questions |
| [CHANGELOG.md](CHANGELOG.md) | Release history |
| [docs/USER_GUIDE.md](docs/USER_GUIDE.md) | How to use RepoSense |
| [docs/CLI_REFERENCE.md](docs/CLI_REFERENCE.md) | Every command and option |
| [docs/CLAUDE_INTEGRATION.md](docs/CLAUDE_INTEGRATION.md) | Claude Code plugin, hook and skill |
| [docs/BRANCH_ANALYSIS.md](docs/BRANCH_ANALYSIS.md) | Exact branch semantics |
| [docs/SESSION_TRACKING.md](docs/SESSION_TRACKING.md) | Sessions, baselines, comparisons |
| [docs/INSTALLATION.md](docs/INSTALLATION.md) | Installation methods |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Common problems |

---

## Roadmap

- [x] Product architecture and MVP specification (Phase 0)
- [ ] Git intelligence core (Phase 1)
- [ ] CLI and output formats (Phase 2)
- [ ] Session awareness (Phase 3)
- [ ] Claude Code integration (Phase 4)
- [ ] Quality and v0.1.0 release (Phase 5)
- [ ] Future: GitHub, Codex, Cursor and VS Code integrations; multi-agent coordination; optional AI insights

Details: [ROADMAP.md](ROADMAP.md).

---

## Design Principles

**Read-only by default** — RepoSense analyzes repositories without modifying Git state ([ADR-0005](docs/decisions/0005-read-only-by-default.md)).

**Git is the source of truth** — branch synchronization and repository state are calculated by Git itself ([ADR-0002](docs/decisions/0002-git-cli-as-source-of-truth.md)).

**AI is optional** — core analysis works without external AI services ([ADR-0003](docs/decisions/0003-local-first-architecture.md)).

**Agent-independent** — the core engine is reusable across coding assistants ([ADR-0004](docs/decisions/0004-claude-code-first-integration.md)).

**Local-first** — repository intelligence and session history stay on your machine ([ADR-0003](docs/decisions/0003-local-first-architecture.md)).

---

## Contributing

Contributions, ideas, bug reports, and feature requests are welcome. The initial focus is a reliable Git intelligence engine before additional editor integrations. Start with [CONTRIBUTING.md](CONTRIBUTING.md); AI agents start with [AGENTS.md](AGENTS.md).

## Security

See [SECURITY.md](SECURITY.md). Please report vulnerabilities privately as described there.

## License

MIT License — see [LICENSE](LICENSE).

---

**RepoSense**

*Understand your repository. Stay in sync. Code with confidence.*


# RepoSense

### Know your codebase before you change it.

RepoSense is a local-first Git intelligence tool that automatically analyzes your repository's history, branch synchronization, working-tree changes, and development activity.

Designed for developers working with AI coding agents, RepoSense provides repository context before you start coding, helping you understand what's changed, what's out of sync, and what needs attention.

**Stop guessing what happened in your repository. Let RepoSense explain it.**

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

RepoSense aims to answer these questions automatically.

## Features

### Git Intelligence
- Automatic repository discovery.
- Current branch and default branch detection.
- Ahead/behind branch synchronization analysis.
- Diverged branch detection.
- Stale branch identification.
- Missing remote tracking branch detection.

### Change Intelligence
- Staged and unstaged change detection.
- Untracked and deleted file detection.
- Recent commit history.
- File-level change summaries.
- Branch-to-branch comparisons.
- Development activity tracking.

### Repository Awareness
- Changes since the previous session.
- New commits and branches.
- Changes merged into the default branch.
- Repository health warnings.
- Suggested next steps before coding.

### AI Coding Agent Integration
- Claude Code session startup integration.
- Reusable `/reposense` skill.
- Machine-readable JSON reports.
- AI-friendly repository summaries.
- Extensible architecture for future agent integrations.

### Local-First Architecture
- Works without an AI API key.
- Git remains the source of truth.
- SQLite-based local session tracking.
- No automatic destructive Git operations.
- Repository data stays local by default.

---

## How It Works

RepoSense uses a shared intelligence engine that analyzes your local Git repository and generates structured reports.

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

The core engine operates independently of any AI coding assistant. Integrations simply consume its reports.

---

## CLI Commands

| Command | Description |
|---|---|
| `reposense scan` | Generate a complete repository report |
| `reposense status` | Inspect working-tree changes |
| `reposense branches` | Analyze branch synchronization |
| `reposense compare main` | Compare current branch with main |
| `reposense history --since 7d` | Inspect recent development activity |
| `reposense since-last-session` | Identify changes since previous session |
| `reposense scan --json` | Generate structured JSON |
| `reposense scan --format claude` | Generate AI-friendly context |
| `reposense scan --format markdown` | Generate Markdown report |

---

## Example Output

```text
REPOSENSE — REPOSITORY INTELLIGENCE

Repository: my-project
Current Branch: feature/authentication
Default Branch: main

WORKING TREE
  3 modified files
  1 staged file
  2 untracked files

BRANCH ANALYSIS

  Branch                  Ahead   Behind   Status
  ------------------------------------------------
  main                       0        0   Synced
  feature/auth               4        2   Diverged
  feature/dashboard          3        0   Ahead
  experiment/ai              0        8   Behind

RECENT ACTIVITY

  - Refactored authentication middleware
  - Updated API response validation
  - Modified dashboard components

WARNINGS

  ! Current branch has diverged from main.
  ! Untracked files detected.
  ! experiment/ai may need attention.

RECOMMENDED NEXT STEPS

  1. Review commits missing from feature/auth.
  2. Inspect changes before switching branches.
  3. Review the stale experiment branch.

Scan complete.
```

*Illustrative output.*

---

## Technology Stack

| Technology | Purpose |
|---|---|
| TypeScript | Core implementation |
| Node.js | Runtime |
| Commander.js | CLI framework |
| Execa | Git subprocess execution |
| Zod | Schema validation |
| SQLite | Local session storage |
| better-sqlite3 | SQLite integration |
| Chalk | Terminal formatting |
| Vitest | Automated testing |

---

## Project Structure

```text
reposense/
├── src/
│   ├── cli/
│   │   ├── commands/
│   │   └── index.ts
│   ├── core/
│   ├── analyzers/
│   ├── integrations/
│   │   └── claude/
│   ├── storage/
│   ├── formatters/
│   └── types/
├── templates/
│   └── claude/
├── tests/
├── package.json
├── tsconfig.json
├── README.md
└── LICENSE
```

---

## Installation

**Development installation**

```bash
git clone https://github.com/YOUR_USERNAME/reposense.git

cd reposense

npm install

npm run build
```

Once the CLI is implemented and linked:

```bash
npm link
```

Run RepoSense:

```bash
reposense scan
```

*Installation instructions will be updated as the MVP implementation evolves.*

---

## Claude Code Integration

RepoSense is designed to integrate with Claude Code through:

**1. Automatic startup scanning**

A `SessionStart` hook analyzes the repository and injects a concise intelligence report into Claude's context.

**2. Manual repository analysis**

Use the `/reposense` skill whenever you want a deeper investigation.

Examples:

- `/reposense` — Analyze the current repository.
- Ask which branches are behind main.
- Ask what changed since the previous session.
- Investigate why a particular branch diverged.
- Identify potentially unfinished development work.

---

## Roadmap

- [x] Product architecture and MVP specification
- [ ] TypeScript project initialization
- [ ] Git repository scanner
- [ ] Working-tree analyzer
- [ ] Branch synchronization engine
- [ ] Commit history analyzer
- [ ] CLI report generation
- [ ] JSON and Markdown output
- [ ] SQLite session tracking
- [ ] Claude Code startup hook
- [ ] `/reposense` skill
- [ ] Claude integration installer
- [ ] Automated test suite
- [ ] GitHub integration
- [ ] Codex integration
- [ ] Cursor and VS Code integrations
- [ ] Advanced AI-powered repository intelligence

---

## Design Principles

**Read-only by default**

RepoSense analyzes repositories without automatically modifying Git state.

**Git is the source of truth**

Branch synchronization and repository state are calculated using Git itself.

**AI is optional**

Core repository analysis works without external AI services.

**Agent-independent**

The core engine is reusable across multiple coding assistants.

**Local-first**

Repository intelligence and session history are stored locally by default.

---

## Contributing

Contributions, ideas, bug reports, and feature requests are welcome.

The initial focus is building a reliable Git intelligence engine before expanding into additional editor integrations.

---

## License

MIT License — see [LICENSE](LICENSE).

---

**RepoSense**

*Understand your repository. Stay in sync. Code with confidence.*

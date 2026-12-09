# Installation

> **Status:** RepoSense v0.1.0 installs as a Claude Code plugin (§4.1), as a global CLI from the GitHub release (§3), or from source (§1). It is not on the npm registry yet, so §2 and the `npm install reposense` commands are **Planned** ([ROADMAP.md](../ROADMAP.md)).

## Requirements

| Requirement | Version | Check |
|---|---|---|
| Node.js | ≥ 22.13 (LTS lines) | `node --version` |
| npm | bundled with Node.js | `npm --version` |
| Git | ≥ 2.30 | `git --version` |
| OS | Windows 10/11, macOS 13+, Linux (x64/arm64, glibc); WSL as Linux | — |

RepoSense needs no network access after installation and no API keys.

## 1. Local Development Installation

For contributors (see [CONTRIBUTING.md](../CONTRIBUTING.md)) and for anyone trying RepoSense before it is published:

```bash
git clone https://github.com/dhruvht612/reposense.git
cd reposense
npm ci
npm run build
npm link            # makes the `reposense` command available globally
reposense --version
```

To undo `npm link`: `npm unlink -g reposense`.

Without `npm link`, run `node dist/cli/index.js <command>` instead of `reposense`. `reposense install claude` then writes the hook in absolute form (`"<node>" "<…/dist/cli/index.js>" hook claude-session-start`), so the hook works even though `reposense` is not on `PATH`. The `/reposense` skill does run the bare `reposense` command, though, so it needs `npm link`.

## 2. npm Registry — Planned

As a project dev dependency (e.g. for scripts or CI):

```bash
npm install --save-dev reposense
npx reposense scan --json
```

The package also exposes the core as a library (`import { scanRepository } from 'reposense'`); the library API is not considered stable before 1.0.

The npm package name is unconfirmed; RepoSense may be published under a scope (e.g. `@<scope>/reposense`) with the same `reposense` command ([DECISIONS.md, OQ-13](../DECISIONS.md#open-technical-questions)).

## 3. Global CLI

From the GitHub release (no npm registry needed):

```bash
npm install -g https://github.com/dhruvht612/reposense/releases/download/v0.1.0/reposense-0.1.0.tgz
reposense --version
reposense scan
```

Once RepoSense is on the npm registry (**Planned**), this becomes `npm install -g reposense`.

Notes:

- With a Node version manager (nvm, fnm, Volta), the global install belongs to the active Node version. If you switch versions, reinstall or the `reposense` command may disappear — this matters for the Claude Code hook ([TROUBLESHOOTING.md](TROUBLESHOOTING.md#claude-hook-not-executing)).
- On Windows, npm creates `reposense.cmd` and `reposense.ps1` shims in the npm global directory, which must be on `PATH`.

## 4. Claude Code Integration

### 4.1 Plugin (recommended for Claude Code users)

This needs no npm install. It requires Node.js ≥ 22.13 and Git ≥ 2.30 on `PATH`. In Claude Code:

```text
/plugin marketplace add dhruvht612/reposense
/plugin install reposense@reposense
```

Claude Code 2.1.275 or later also accepts `/plugin install reposense --marketplace dhruvht612/reposense`.

- The plugin adds the `SessionStart` hook and the `/reposense:reposense` skill. Its options are under `/plugin` → RepoSense: `enabled`, `budget_ms` and `max_chars`.
- It never touches `settings.json`. Disable or remove it with `/plugin`.
- Installation downloads nothing beyond the plugin files and runs no npm install ([ADR-0008](decisions/0008-claude-code-plugin-distribution.md)).
- If you used `reposense install claude` before, run `reposense uninstall claude` first so the hook doesn't run twice.

Contributors can load a working copy with `claude --plugin-dir ./plugin`, after running `npm run build:plugin`.

### 4.2 From an npm or source install

After the CLI is installed:

```bash
reposense install claude --dry-run   # review what will change
reposense install claude             # user scope (all repositories)
```

or for one repository only:

```bash
cd ~/src/acme-app
reposense install claude --scope project
```

What it does ([CLAUDE_INTEGRATION.md §7](CLAUDE_INTEGRATION.md#7-installation)):

- adds a `SessionStart` hook running `reposense hook claude-session-start` to Claude Code `settings.json`, preserving all existing settings and backing up the original file;
- installs the `/reposense` skill;
- records what it installed so that `reposense uninstall claude` can remove exactly that.

Privacy note: the hook's summary is added to your Claude Code conversation context ([SECURITY.md §15](../SECURITY.md#15-privacy-and-data-collection)).

Verify: start a new Claude Code session in a Git repository; the session context should include a RepoSense summary. Then try `/reposense`.

## 5. Upgrading

Install the newer release's `.tgz` the same way as in §3. Plugin users update with `/plugin`. Once RepoSense is on the npm registry (**Planned**): `npm install -g reposense@latest`.

The session database is migrated automatically on first use, with a backup of the previous version ([DATA_MODEL.md §9](../DATA_MODEL.md#9-migration-strategy)). Re-run `reposense install claude` after major upgrades to refresh the skill file.

## 6. Uninstalling

Order matters: remove the integration before the package.

```bash
reposense uninstall claude              # and/or --scope project in each repository where installed
npm uninstall -g reposense
```

Optionally delete stored data (session history, backups, config):

| Platform | Default RepoSense home |
|---|---|
| Windows | `%LOCALAPPDATA%\reposense` |
| macOS | `~/Library/Application Support/reposense` |
| Linux / WSL | `~/.local/share/reposense` (or `$XDG_DATA_HOME/reposense`) |

## 7. Verifying an Installation

```bash
reposense --version
git --version
reposense status --cwd /path/to/any/repo
```

If something fails, see [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

# Troubleshooting

> **Status:** RepoSense is implemented and runs from source (v0.1.0-dev). This guide was written before the implementation, so not every message below has been checked against the actual output yet; that check is part of the Phase 5 documentation pass. Error codes and exit codes come from [TECHNICAL_SPEC.md §10](../TECHNICAL_SPEC.md#10-error-handling).

General diagnostics:

```bash
reposense --version
git --version
node --version
reposense scan --debug          # redacted debug log on stderr
```

Before sharing debug output in an issue, review it for anything sensitive. RepoSense redacts known secret patterns but cannot guarantee complete redaction.

---

## Git not installed

**Symptom:** `reposense: error: Git was not found` — exit code 4 (`E_GIT_NOT_FOUND`), or `Git 2.25.1 is older than the minimum supported version 2.30` (`E_GIT_UNSUPPORTED`).

**Causes and fixes:**

- Git is not installed → install Git (Windows: Git for Windows; macOS: Xcode Command Line Tools or Homebrew; Linux: distribution package).
- Git is installed but not on `PATH` for this process (common for GUI-launched apps and hooks) → set `REPOSENSE_GIT_PATH` to the absolute path of the Git executable, e.g. `C:\Program Files\Git\cmd\git.exe` or `/usr/bin/git`.
- RepoSense ignores `git` executables in the current directory or in relative `PATH` entries by design ([SECURITY.md §3](../SECURITY.md#3-safe-subprocess-execution)).

## Not inside a Git repository

**Symptom:** `not a Git repository: <path>` — exit code 3 (`E_NOT_A_REPO`).

**Fixes:**

- `cd` into the repository or pass `--cwd <path>`.
- Bare repositories are not supported (`E_BARE_REPO`); use a worktree.
- `fatal: detected dubious ownership` from Git: the repository is owned by another user. Git's `safe.directory` protection applies; RepoSense never bypasses it. If you trust the repository, add it with `git config --global --add safe.directory <path>` (your decision).
- The Claude Code hook does nothing outside repositories by design.

## Unknown default branch

**Symptom:** finding `DEFAULT_BRANCH_UNKNOWN`; branch-vs-default columns empty.

**Why:** none of the detection strategies found a branch ([BRANCH_ANALYSIS.md §3](BRANCH_ANALYSIS.md#3-default-branch-detection)): no `origin/HEAD`, no `main`/`master`, and `init.defaultBranch` does not exist locally.

**Fixes:**

- Configure it in `.reposense.json` at the worktree root or in the user config: `{ "defaultBranch": "develop" }`.
- Or set the remote HEAD yourself: `git remote set-head origin --auto` (contacts the remote and writes a local ref — your decision; RepoSense will not run it).

**Wrong default branch detected:** check `defaultBranch.source` in `reposense scan --json`. `remote-head` comes from `refs/remotes/origin/HEAD`, which is set at clone time and may be outdated if the remote's default branch changed.

## Missing remote

**Symptom:** finding `NO_REMOTES`; upstream column shows `no upstream`; freshness not shown.

This is not an error. Branch comparisons use the local default branch. Add a remote with `git remote add` if you want remote comparisons.

**Branch has no upstream** (`NO_UPSTREAM`): the branch was never pushed or tracking was not set. `git push -u origin <branch>` sets it (your decision).

**Upstream `gone`** (`UPSTREAM_GONE`): the tracked remote branch no longer exists in your local remote-tracking refs — typically deleted on the remote and pruned by `git fetch --prune`. Review whether the branch was merged (`mergedIntoDefault`) before deciding to delete it yourself.

## Stale remote-tracking references

**Symptom:** `REMOTE_REFS_STALE` / `REMOTE_REFS_AGING` / `REMOTE_FRESHNESS_UNKNOWN`; or counts that disagree with what the hosting site shows.

**Why:** RepoSense never contacts remotes. All "ahead/behind origin" numbers are relative to your last fetch ([BRANCH_ANALYSIS.md §8](BRANCH_ANALYSIS.md#8-remote-synchronization-freshness)).

**Fixes:**

- Run `git fetch` (or `git fetch --all --prune`) yourself, then scan again.
- `unknown` after a fresh clone is expected until the first fetch.
- Freshness is repository-wide: fetching one remote updates the timestamp even if another remote was not fetched.

## Claude hook not executing

**Symptom:** new Claude Code sessions show no RepoSense context.

Check in order:

1. **Plugin installed and enabled?** `/plugin` lists `reposense` and shows the `enabled` option. The plugin hook runs `node`, so `node` (≥ 22.13) must be on the `PATH` Claude Code starts with. If you installed both the plugin and `install claude`, the context appears twice; run `reposense uninstall claude`.
1. **Installed with `install claude`?** `reposense install claude --dry-run` reports "already installed" if the entry exists. Inspect `~/.claude/settings.json` (or `<repo>/.claude/settings.json` for project scope) for a `SessionStart` hook with command `reposense hook claude-session-start`.
2. **Inside a repository?** The hook outputs nothing outside Git repositories.
3. **Disabled?** `REPOSENSE_DISABLE=1` in the environment Claude Code was started from.
4. **Command resolvable by Claude Code?** Hooks may run with a different `PATH` than your interactive shell (GUI launch, Node version managers). Run the manual test from the same environment:

   ```bash
   echo '{"session_id":"t","cwd":"'"$PWD"'","hook_event_name":"SessionStart","source":"startup"}' \
     | reposense hook claude-session-start --debug
   ```

   If `reposense` is not found from Claude Code's environment, reinstall with `reposense install claude` after making `reposense` available on the global `PATH`; the installer falls back to an absolute path when the bare command does not resolve ([DECISIONS.md, OQ-11](../DECISIONS.md#open-technical-questions)).
5. **Too slow?** If the hook exceeds Claude Code's hook timeout, its output is discarded. RepoSense limits itself to `hook.budgetMs` (5 s); large repositories may need `workingTree.untracked: "no"` or a lower `branches.maxBranches`.
6. **Settings precedence / protocol changes:** Claude Code's hook format is external; see the verification notes in [CLAUDE_INTEGRATION.md §10](CLAUDE_INTEGRATION.md#10-verification-checklist).

**Package removed before uninstalling the hook:** remove the `SessionStart` entry whose command contains `reposense hook claude-session-start` from `settings.json` manually (a backup of the pre-install file is in `<RepoSense home>/backups/`), or reinstall RepoSense and run `reposense uninstall claude`.

## Skill not detected

**Symptom:** `/reposense` is not recognized in Claude Code.

1. Plugin users: the skill is `/reposense:reposense`, because plugin skills are namespaced.
1. Check the file exists: `~/.claude/skills/reposense/SKILL.md` (user scope) or `<repo>/.claude/skills/reposense/SKILL.md` (project scope).
2. The frontmatter must contain `name: reposense` and a `description`. If you edited the file, compare with a fresh copy: `reposense install claude --no-hook --dry-run`.
3. Restart Claude Code; skills may be loaded at session start **[VERIFY]**.
4. Project-scope skills are only available when Claude Code is started in that repository.
5. If a different `SKILL.md` already existed at that path, the installer did not overwrite it; check the install output warnings.

## SQLite initialization errors

**Symptom:** finding `SESSION_STORAGE_UNAVAILABLE`; `since-last-session` exits 5 (`E_STORAGE_UNAVAILABLE`). Scans still work.

| Cause | Message hint | Fix |
|---|---|---|
| `node:sqlite` unavailable (Node.js older than 22.13) | "Session storage unavailable: failed to open storage: …" | Upgrade Node.js to 22.13 or later. Analysis still works without storage. |
| Database from a newer RepoSense | "database schema version N is newer than supported" | Upgrade RepoSense. |
| Corrupt database | "database corrupt; moved to reposense.db.corrupt-<timestamp>" | Nothing; a new database is created on the next recorded scan. Session history starts over. |
| Locked (another process holding a write lock too long) | "database is locked" | Retry; check for stuck processes. The hook skips recording rather than waiting. |
| Home directory not writable | "permission denied" | See next section, or set `REPOSENSE_HOME` to a writable directory. |

To reset all session data, delete the RepoSense home directory ([INSTALLATION.md §6](INSTALLATION.md#6-uninstalling)).

## Permission errors

| Situation | Fix |
|---|---|
| Cannot create RepoSense home | Check permissions of the parent (`%LOCALAPPDATA%`, `~/Library/Application Support`, `~/.local/share`); or set `REPOSENSE_HOME`. |
| `install claude` cannot write `settings.json` (exit 6) | Check ownership/permissions of `~/.claude/`; files managed by an administrator or enterprise policy cannot be changed by RepoSense. |
| Installer refuses a symlinked path | By design ([SECURITY.md §10](../SECURITY.md#10-symlinks-and-path-traversal)); replace the symlink or install at another scope. |
| `npm install -g` fails with EACCES (macOS/Linux) | Use a Node version manager or configure an npm prefix in your home directory; avoid `sudo npm install -g`. |

## Windows path issues

| Symptom | Fix |
|---|---|
| `Filename too long` from Git | `git config --global core.longpaths true` (your decision), and enable long paths in Windows if required. |
| Same repository appears twice in session history (`C:\src\x` and `c:\src\x`, or via a mapped drive / junction) | RepoSense canonicalizes paths with `realpath` and normalizes drive-letter case; mapped network drives vs UNC paths may still differ. Use one consistent path. |
| Repository on WSL filesystem accessed from Windows (`\\wsl$\...`) or vice versa (`/mnt/c/...`) | Supported best-effort; slow; separate session histories per environment ([DECISIONS.md, OQ-06](../DECISIONS.md#open-technical-questions)). Prefer running RepoSense in the same environment as the repository. |
| `--cwd` with trailing backslash or quotes in PowerShell | Quote paths: `reposense scan --cwd "C:\src\my repo"`. |
| Garbled non-ASCII file names | RepoSense sets `core.quotepath=false` and reads paths as UTF-8; ensure the terminal uses UTF-8 (`chcp 65001` in cmd.exe). |
| Colors shown as escape codes in old consoles | Use Windows Terminal, or `--no-color` / `NO_COLOR=1`. |

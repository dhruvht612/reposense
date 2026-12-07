# CLI Reference

> **Status: Implemented (v0.1.0-dev).** Every command below exists. Two known gaps: `since-last-session` reports every changed branch as *rewritten* (ancestry classification is planned), and `--help` / `--version` print a stray `reposense: error:` line after their output. This reference remains the goal for v0.1.0 and is normative together with [TECHNICAL_SPEC.md §5–6](../TECHNICAL_SPEC.md#5-cli-design). If they ever disagree, TECHNICAL_SPEC.md wins and this file must be fixed.

## Synopsis

```text
reposense [global options] <command> [command options] [arguments]
```

| Command | Purpose |
|---|---|
| [`scan`](#reposense-scan) | Full repository report |
| [`status`](#reposense-status) | Working tree, HEAD and in-progress operations |
| [`branches`](#reposense-branches) | Branch synchronization overview |
| [`compare <base> [head]`](#reposense-compare) | Compare two refs |
| [`history`](#reposense-history) | Recent commits |
| [`since-last-session`](#reposense-since-last-session) | Changes since the previous session |
| [`dashboard [paths...]`](#reposense-dashboard) | Local read-only web dashboard |
| [`install claude`](#reposense-install-claude) | Install Claude Code hook and skill |
| [`uninstall claude`](#reposense-uninstall-claude) | Remove Claude Code hook and skill |
| [`hook claude-session-start`](#reposense-hook-claude-session-start-internal) | Internal: Claude Code SessionStart hook |

## Global Options

| Option | Description | Default |
|---|---|---|
| `-C, --cwd <path>` | Analyze the repository containing `<path>`. | current directory |
| `-f, --format <format>` | `terminal`, `json`, `markdown`, `claude` | `terminal` |
| `--json` | Same as `--format json`. | — |
| `--no-color` | Disable colors. Also disabled when output is not a terminal or `NO_COLOR` is set. | — |
| `--config <path>` | Extra config file layered over the user config. | — |
| `-v, --verbose` | Informational logs on stderr. | — |
| `--debug` | Debug logs (redacted) and stack traces on stderr. | — |
| `--timeout <ms>` | Timeout for each Git command. | `10000` |
| `-V, --version` | Print version and exit. | — |
| `-h, --help` | Help for RepoSense or a command. | — |

## Exit Codes

| Code | Meaning |
|---|---|
| 0 | Success (findings never change the exit code) |
| 1 | Internal error (please report) |
| 2 | Invalid usage or input (unknown option, bad ref, bad duration, invalid config) |
| 3 | Not a Git repository / bare repository / `--cwd` missing |
| 4 | Git not found or older than 2.30 |
| 5 | Session storage unavailable (`since-last-session` only) |
| 6 | Integration install/uninstall failed |

`hook claude-session-start` always exits 0.

## Output Formats

| Format | Use | Notes |
|---|---|---|
| `terminal` | Humans in a terminal | Colors when supported; sanitized text |
| `json` | Scripts and tools | One JSON document; `schemaVersion: "1.0"`; schema in [DATA_MODEL.md §6](../DATA_MODEL.md#6-report-structures) |
| `markdown` | Issues, notes, PR descriptions | GitHub-flavored Markdown |
| `claude` | AI agents | Compact, delimited, ≤ 4,000 characters by default |

With `--json`, fatal errors are also printed to stdout as:

```json
{ "schemaVersion": "1.0", "error": { "code": "E_NOT_A_REPO", "message": "not a Git repository: /tmp", "hint": "run RepoSense inside a Git working tree, or pass --cwd <path>" } }
```

---

## `reposense scan`

Full report: repository, HEAD, default branch, operation, working tree, worktrees, remotes and fetch freshness, branches, recent commits, changes against the default branch, findings, and a short "since last session" summary. Records a snapshot for session tracking unless `--no-record` is given.

| Option | Description | Default |
|---|---|---|
| `--no-record` | Do not store this scan. | records |
| `--max-branches <n>` | Analyze at most `n` branches (1–1000); current and default branch always included. | `50` |
| `--recent <n>` | Number of recent commits (0–200). | `10` |
| `--stale-days <n>` | Staleness threshold in days (1–3650). | `30` |
| `--no-untracked` | Skip untracked files (faster in huge trees). | — |

Examples:

```bash
reposense scan
reposense scan --json > report.json
reposense scan --format claude
reposense scan --format markdown > repo-status.md
reposense scan --cwd ~/src/acme-app --no-record
```

Terminal output: see [TECHNICAL_SPEC.md §12.1](../TECHNICAL_SPEC.md#121-terminal-format). JSON: see [DATA_MODEL.md §6.1](../DATA_MODEL.md#61-reposense-scan---json-abridged).

Errors: exit 3 outside a repository; exit 4 without Git. Storage problems do not fail the scan; they appear as `SESSION_STORAGE_UNAVAILABLE` and the report has no session section.

## `reposense status`

HEAD, upstream synchronization of the current branch, in-progress operation, and working tree. Does not analyze other branches and never records.

| Option | Description | Default |
|---|---|---|
| `--no-untracked` | Skip untracked files. | — |
| `--max-files <n>` | Maximum files listed per category (1–5000). | `200` |

```text
$ reposense status
HEAD          feature/auth @ 3f2a9c1, tracking origin/feature/auth: ahead 2 (as of last fetch, 3 days ago)
Operation     none
Staged (1)    M  src/auth/middleware.ts        +12 -4
Unstaged (3)  M  src/auth/token.ts             +8 -1
              M  src/api/validate.ts           +3 -3
              M  README.md                     +1 -0
Untracked (2) notes.txt
              src/auth/session.ts
```

## `reposense branches`

Synchronization table for local branches.

| Option | Description | Default |
|---|---|---|
| `--max-branches <n>` | Cap on analyzed branches. | `50` |
| `--stale-days <n>` | Staleness threshold. | `30` |
| `--remote` | Also list remote-tracking branches with no local counterpart. | — |
| `--sort <key>` | `recent`, `name`, or `behind` | `recent` |

```text
$ reposense branches
Default branch main (from origin/HEAD) · base ref origin/main · last fetch 3 days ago (aging)

BRANCH               UPSTREAM                 VS ORIGIN/MAIN          AGE   NOTES
* feature/auth       ahead 2                  diverged +4 / -6        0d
  feature/dashboard  synchronized             ahead +3 / -0           2d    worktree ../acme-dash
  fix/token-refresh  no upstream              ahead +1 / -0           0d
  experiment/ai      gone                     behind +0 / -8          41d   stale · no unique commits
  main               synchronized             synchronized            1d

Counts compare local refs. Remote-tracking refs were last updated 3 days ago.
```

Status words: `synchronized`, `ahead`, `behind`, `diverged`, `unrelated`; upstream states: `tracking` (shown as its sync status), `no upstream`, `gone`. Definitions: [BRANCH_ANALYSIS.md](BRANCH_ANALYSIS.md).

## `reposense compare`

```text
reposense compare <base> [head]
```

Compares `head` (default `HEAD`) with `base`. `reposense compare main` compares the current branch with `main`; if `main` exists only as a remote-tracking ref (e.g. `origin/main`), that ref is used and named in the output.

| Option | Description | Default |
|---|---|---|
| `--max-commits <n>` | Commits listed per side (0–1000). | `50` |
| `--no-files` | Omit the changed-file list. | — |

```text
$ reposense compare main
feature/auth (3f2a9c1) vs origin/main (9c8b7a6) — diverged: 4 ahead, 6 behind
Merge base 5e6f7a8 · origin/main as of last fetch 3 days ago

Only in feature/auth (4)
  3f2a9c1  Refactor authentication middleware
  ...
Only in origin/main (6)
  9c8b7a6  Bump dependencies
  ...
Files changed since merge base (2): +125 -12
  M  src/auth/middleware.ts   +40 -12
  A  src/auth/token.ts        +85 -0
```

Errors:

| Case | Result |
|---|---|
| Ref does not exist | exit 2: `unknown ref: 'mian'` |
| Ref fails validation (leading `-`, control characters, `a..b`) | exit 2 with the rule violated |
| No common history | status `unrelated`; no merge base; file list omitted |

## `reposense history`

Recent commits, newest first, filtered by committer date.

| Option | Description | Default |
|---|---|---|
| `--since <when>` | `30m`, `12h`, `7d`, `2w`, or ISO date/datetime | `7d` |
| `--until <when>` | Same grammar | now |
| `--ref <ref>` | Ref to walk (exclusive with `--all`) | `HEAD` |
| `--all` | All local branches, deduplicated, annotated with branch names | — |
| `--max-count <n>` | Maximum commits (1–5000) | `50` |
| `--stat` | Per-commit file statistics | — |

```bash
reposense history --since 7d
reposense history --since 2026-12-01 --all --stat
reposense history --ref origin/main --since 2w --json
```

Errors: invalid duration (`7days`, `0d`) → exit 2 with the accepted grammar.

## `reposense since-last-session`

Compares the current state with the baseline scan from the previous session ([SESSION_TRACKING.md](SESSION_TRACKING.md)).

| Option | Description | Default |
|---|---|---|
| `--session <id>` | Use a specific RepoSense session's latest scan as baseline. | automatic |
| `--scan <id>` | Use a specific scan as baseline. | automatic |
| `--record` | Also record the current state. | — |
| `--max-branches <n>` | Branch analysis cap (1-1000). | config |

Example output: [SESSION_TRACKING.md §10](SESSION_TRACKING.md#10-examples).

| Case | Result |
|---|---|
| No previous scan for this worktree | exit 0, "No previous session recorded for this worktree. Run `reposense scan` to record one." |
| Storage unavailable | exit 5 with the reason and a hint |
| Unknown `--scan`/`--session` ID | exit 2 |

## `reposense dashboard`

Starts the local, read-only web dashboard ([ADR-0006](decisions/0006-local-web-dashboard.md)). Full behavior and the API: [TECHNICAL_SPEC.md §6.11](../TECHNICAL_SPEC.md#611-reposense-dashboard).

| Option | Description | Default |
|---|---|---|
| `[paths...]` | Directories inside the repositories to serve; duplicates collapse | working directory (or `--cwd`) |
| `--port <n>` | Port on `127.0.0.1` (`0` = any free port). A busy default port falls back to a free one; a busy port you asked for exits 2 | `4317` |
| `--no-record` | Do not record dashboard scans | records |

```text
$ reposense dashboard
RepoSense dashboard: http://127.0.0.1:4317/#token=…
Press Ctrl+C to stop.
```

Listens on loopback only. Every API call needs the per-run token, and it never opens a browser itself. Exits 0 on Ctrl+C.

## `reposense install claude`

Installs the SessionStart hook and the `/reposense` skill ([CLAUDE_INTEGRATION.md §7](CLAUDE_INTEGRATION.md#7-installation)).

| Option | Description | Default |
|---|---|---|
| `--scope <scope>` | `user` or `project` | `user` |
| `--no-hook` | Skill only | — |
| `--no-skill` | Hook only | — |
| `--dry-run` | Show the plan; write nothing | — |
| `-y, --yes` | No confirmation prompt (required when not in a terminal) | — |

```text
$ reposense install claude --dry-run
Install plan (scope: user)
  modify    ~/.claude/settings.json
            + hooks.SessionStart[]: { type: "command", command: "reposense hook claude-session-start", timeout: 10 }
  backup    ~/.local/share/reposense/backups/claude-settings-user-20261206T101500Z.json
            copy of the current settings file
  create    ~/.claude/skills/reposense/SKILL.md
            the /reposense skill (pre-approves read-only "reposense" commands)
Dry run: no files written.
```

Without `--yes` and `--dry-run`, a terminal prompts `Proceed? [y/N]`; when stdin is not a terminal the command exits 2. Re-running an install that is already current prints "Nothing to change." and writes nothing. A `SKILL.md` that RepoSense did not install (or that was edited since) is never overwritten; the plan shows it as `skip` with a warning. If `reposense` is not on `PATH`, the hook command is written in absolute form (`"<node>" "<…/dist/cli/index.js>" hook claude-session-start`).

Errors (exit 6): settings file is not valid JSON; target is a symlink outside its expected location; permission denied; write failed. In all cases the original file is unchanged.

## `reposense uninstall claude`

Removes only what RepoSense installed ([CLAUDE_INTEGRATION.md §8](CLAUDE_INTEGRATION.md#8-uninstallation)).

| Option | Description | Default |
|---|---|---|
| `--scope <scope>` | `user` or `project` | `user` |
| `--dry-run` | Show the plan; write nothing | — |
| `-y, --yes` | No confirmation prompt | — |

Nothing installed → exit 0 with "RepoSense is not installed for Claude Code (scope: user)."

## `reposense hook claude-session-start` (internal)

Called by Claude Code; not intended for direct use. Reads SessionStart JSON on stdin and writes the hook response on stdout. Always exits 0. Accepts `--debug` (logs to stderr). Budget: `hook.budgetMs` (default 5000) for the whole run and `hook.commandTimeoutMs` (default 3000) per Git command; on budget expiry it emits a one-line `complete="false"` notice. `source: "compact"` re-emits context without recording; `REPOSENSE_NO_RECORD=1` disables recording; `REPOSENSE_DISABLE=1`, invalid stdin, or a directory outside a repository produce no output. See [CLAUDE_INTEGRATION.md §4–5](CLAUDE_INTEGRATION.md#4-sessionstart-behavior).

Manual test:

```bash
echo '{"session_id":"test","cwd":"'"$PWD"'","hook_event_name":"SessionStart","source":"startup"}' \
  | reposense hook claude-session-start
```

## Environment Variables

| Variable | Effect |
|---|---|
| `REPOSENSE_HOME` | Directory for config, database and backups |
| `REPOSENSE_GIT_PATH` | Absolute path to the Git executable |
| `REPOSENSE_LOG_LEVEL` | `error`, `warn`, `info`, `debug` |
| `REPOSENSE_SESSION_ID` | Session identity shared by several commands |
| `REPOSENSE_DISABLE` | `1` makes the hook a no-op |
| `REPOSENSE_NO_RECORD` | `1` disables recording everywhere |
| `NO_COLOR` | Disables colors |

Configuration files: [TECHNICAL_SPEC.md §11](../TECHNICAL_SPEC.md#11-configuration-management).

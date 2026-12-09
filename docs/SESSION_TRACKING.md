# Session Tracking

| Field | Value |
|---|---|
| Status | Normative for the MVP. Implemented, including ancestry-based classification (§6), newly-merged detection and retention (§8). Rewritten refs raise the `HISTORY_REWRITTEN` finding in `since-last-session`. Not yet implemented: per-ref commit lists for advanced refs. |
| Last updated | 2026-12-07 |
| Related | [PRD.md §10.4](../PRD.md#104-session-awareness) · [DATA_MODEL.md](../DATA_MODEL.md) · [ARCHITECTURE.md §8.1](../ARCHITECTURE.md#81-session-comparison-workflow) · [CLAUDE_INTEGRATION.md](CLAUDE_INTEGRATION.md) |

Session tracking lets RepoSense answer "what changed since I (or my agent) last worked here?". It stores compact snapshots of recorded scans and compares the current repository state against a **baseline** snapshot.

## 1. Concepts

| Term | Definition |
|---|---|
| **Scan** | One analysis run that produces a report. |
| **Recorded scan** | A scan whose snapshot is stored in the database. |
| **Session** | A period of work in one worktree with a stable identity. A session contains one or more recorded scans. |
| **Current session** | The session the current command belongs to, if any. |
| **Baseline** | The recorded scan the current state is compared with: normally the most recent recorded scan in this worktree that belongs to a *different* session than the current one. |
| **Session diff** | The differences between the baseline snapshot and the current state. |

## 2. What Constitutes a Session

| Origin | Session boundary | `sessions.source` |
|---|---|---|
| Claude Code | One Claude Code session (`session_id` from hook input), per worktree. | `claude` |
| Environment | Any process with `REPOSENSE_SESSION_ID` set; all commands sharing the value belong to one session. Used by the Claude hook to link later CLI calls (e.g. from `/reposense`) to the Claude session, and available to other tools and scripts. | `env` (or `claude` when set by the hook — see §3) |
| Plain CLI | Each recorded `reposense scan` without a session ID starts and ends its own one-scan session. | `cli` |
| Dashboard | Every recorded scan of one `reposense dashboard` server run (FR-077). The run is identified by an external id derived from its one-time token. | `dashboard` |

Consequence for plain CLI users: "since last session" means "since the last recorded scan in this worktree". This is simple and predictable; users who want longer sessions can set `REPOSENSE_SESSION_ID`.

## 3. Session Identification

### 3.1 Claude Code

The SessionStart hook input includes `session_id` and `source` **[VERIFY field names and values against official docs; see [CLAUDE_INTEGRATION.md §10](CLAUDE_INTEGRATION.md#10-verification-checklist)]**.

| `source` | RepoSense behavior | Baseline | Records scan? |
|---|---|---|---|
| `startup` | Look up or create session `(worktree, claude, session_id)`. | Latest scan in this worktree from a different session. | Yes (`claude-startup`) |
| `resume` | Look up session by `session_id`; create if not found. | If the same session already has scans: its latest scan ("what changed while this conversation was paused"). Otherwise as `startup`. | Yes (`claude-resume`) |
| `clear` | Treated as the start of a new RepoSense session, because the conversation context was cleared. If Claude Code reports a `session_id` RepoSense already knows, the new session's `external_id` is `<session_id>#clear-<n>` so the sessions stay distinct **[VERIFY whether `/clear` issues a new `session_id`]**. | Latest scan from a different session. | Yes (`claude-clear`) |
| `compact` | Context was compacted. Re-emit a compact report so the agent regains repository context. | Same baseline as the session's first scan. | **No** — compaction is not new repository activity. |
| unknown value | Treat as `startup`. | — | Yes (`claude-startup`) |

Whether Claude Code keeps the same `session_id` on resume is unverified ([OQ-09](../DECISIONS.md#open-technical-questions)). If it issues a new ID, `resume` behaves like `startup`, which is still correct, only less specific.

### 3.2 Linking CLI calls to the Claude session

If Claude Code provides a mechanism for SessionStart hooks to export environment variables to later commands in the session (believed to be a `CLAUDE_ENV_FILE` path **[VERIFY]**), the hook appends:

```bash
export REPOSENSE_SESSION_ID=<claude session_id>
```

The line is shell (`export`) syntax, so it is understood to reach only commands Claude runs through its Bash tool. On Windows, commands run through a PowerShell tool will not see `REPOSENSE_SESSION_ID` **[VERIFY V-10]**. To check it, have Claude run `echo $REPOSENSE_SESSION_ID` through Bash, not `$env:REPOSENSE_SESSION_ID` in PowerShell. Without the variable, the CLI falls back as described below.

Then `reposense since-last-session` run by Claude via `/reposense` knows the current session and compares against the *previous* session's baseline, rather than against the scan the hook just recorded. If the mechanism is unavailable, `since-last-session` falls back to the rule in §4 and states which baseline it used.

### 3.3 Session ID format

- RepoSense session IDs are UUID v4, generated locally.
- External IDs (Claude `session_id`, `REPOSENSE_SESSION_ID`) are stored as opaque strings (max 200 characters, control characters rejected). They are never shown in Claude-format output.
- When `REPOSENSE_SESSION_ID` is set, the CLI looks up the session by `(worktree, external_id)` regardless of `source`, so CLI calls made inside a Claude Code session join the session the hook created. If no such session exists, one is created with `source = env`.

## 4. Baseline Selection

For worktree `W` and current session `S` (possibly none):

1. If `--scan <id>` is given → that scan (must belong to `W`'s repository; otherwise exit 2).
2. If `--session <id>` is given → the latest scan of that session.
3. If `S` exists and the trigger is `claude-resume` and `S` has scans → latest scan of `S`.
4. Otherwise → the latest recorded scan in `W` whose session ≠ `S` (if `S` is none: the latest recorded scan in `W`).
5. None found → `status: no-baseline`.

Baselines are per **worktree**, not per repository: two agents in two worktrees each compare with their own history. Ref-level changes (new commits on `main`) are visible from every worktree because refs are shared.

## 5. What Is Captured

Per recorded scan ([DATA_MODEL.md §5](../DATA_MODEL.md#5-scans-sessions-and-sqlite-schema)):

- HEAD branch, HEAD commit, detached flag.
- Default branch name, base ref and its commit.
- Every analyzed local branch and remote-tracking ref: name, commit ID, upstream state and counts, base counts, merged flag, tip date.
- Working-tree counts; dirty paths (capped; optional via `storage.recordPaths`).
- Operation state; last fetch time.
- Finding codes and redacted messages.
- Tool and schema versions; duration; completeness.

Not captured: file contents, diffs, commit messages, emails, remote URLs ([SECURITY.md §9](../SECURITY.md#9-sqlite-data-protection-and-file-permissions)).

## 6. How Scans Are Compared

Given baseline snapshot `B` and current state `C`:

| Change | Rule | Git used |
|---|---|---|
| Ref added | In `C`, not in `B`. | — |
| Ref deleted | In `B`, not in `C`. Marked "deleted (merged)" if `B`'s tip is an ancestor of the current base ref. | `merge-base --is-ancestor` |
| Ref advanced | Tip changed and `B` tip is an ancestor of `C` tip. `newCommits = rev-list --count B..C`. | `merge-base --is-ancestor`, `rev-list --count` |
| Ref rewritten | Tip changed and `B` tip is **not** an ancestor of `C` tip (force-push, rebase, reset). Finding `HISTORY_REWRITTEN`. | `merge-base --is-ancestor` |
| Baseline commit unavailable | `cat-file -e <B tip>^{commit}` fails (garbage-collected after rewrite, or another clone). Classified as rewritten with `newCommits: null` and a note. | `cat-file -e` |
| Newly merged | `B.base_ahead > 0` and `B` tip is now an ancestor of the current base ref ([BRANCH_ANALYSIS.md §9](BRANCH_ANALYSIS.md#9-merged-branches)). | `merge-base --is-ancestor` |
| Default branch progress | `rev-list --count <B base oid>..<C base oid>` when ancestor; otherwise rewritten. | `rev-list --count` |
| HEAD change | Branch switched, or commit changed. | — |
| Working tree | Count deltas; `newlyDirty` = paths in `C` not in `B`; `newlyClean` = paths in `B` not in `C` (only when both snapshots recorded paths). | — |
| Fetch activity | `C.lastFetchAt > B.lastFetchAt`. | — |

Commit lists for advanced refs (subjects, authors) are read live from Git, capped at 20 per ref in full output and summarized in Claude format.

Ref comparison is bounded: at most `maxBranches` local refs plus their remote counterparts; ancestry checks run with bounded concurrency and respect the deadline. If the deadline is hit, remaining refs are reported as "not compared".

## 7. Handling Missing History

| Situation | Behavior |
|---|---|
| No database yet | Treated as no baseline; created lazily on first recorded scan. |
| No baseline for this worktree | `status: no-baseline`; message "No previous session recorded for this worktree." Exit 0. |
| Baseline from an older RepoSense with fewer fields | Missing fields treated as unknown; comparison continues. |
| Baseline commits garbage-collected | Rewritten with unknown counts (§6). |
| Branch existed but was outside `maxBranches` in the baseline | Reported as "not tracked in baseline", not as "added". |
| Path lists disabled in either snapshot | Only counts compared; `pathsAvailable: false`. |
| Database newer than RepoSense / corrupt / unwritable | `status: unavailable`, finding `SESSION_STORAGE_UNAVAILABLE`; `since-last-session` exits 5; `scan` and the hook continue without session data. |
| Repository moved or re-cloned | New repository identity; no baseline (OQ-04). |
| Clock changes | Ordering uses `started_at`; ties broken by insertion order. A baseline "in the future" is still used but flagged in `notes`. |

## 8. Storage Retention

Retention runs after each recorded scan ([DATA_MODEL.md §8](../DATA_MODEL.md#8-retention-policy)):

- Keep scans for 90 days and at most 200 per worktree (configurable).
- Never delete the baseline in use, or the latest scan of a recently active session with an external id (a Claude session, `REPOSENSE_SESSION_ID`, or a dashboard run). Plain CLI scans are one-scan sessions and count toward the cap like any other scan.
- Remove empty sessions, stale worktrees and orphan repositories.
- Users can delete everything by removing the RepoSense home directory, or disable recording with `scan.record: false` / `REPOSENSE_NO_RECORD=1`.

## 9. Multiple Repositories and Worktrees

- One database holds all repositories, keyed by the canonical common Git directory ([DATA_MODEL.md §3](../DATA_MODEL.md#3-repository-identity)).
- Each worktree has its own sessions and baselines; repository-level refs are shared, so a commit to `main` made in worktree A appears as "main advanced" in worktree B's next session diff.
- Concurrent sessions (several Claude Code sessions starting at once) are safe: WAL mode, `busy_timeout`, and short single-transaction writes. If the lock cannot be acquired within the hook budget, recording is skipped for that run with a debug log; the report is still emitted.
- Nested repositories and submodules are separate repositories; RepoSense analyzes only the repository containing the working directory.

## 10. Examples

```text
$ reposense since-last-session
Since last session — baseline 2026-12-04 17:42 UTC (2 days ago, Claude Code session)

HEAD          feature/auth  1111111 → 3f2a9c1 (2 new commits)
origin/main   advanced by 6 commits (fetched since baseline)
New branches  fix/token-refresh
Deleted       chore/deps (merged into origin/main)
Merged        feature/billing is now merged into origin/main
Rewritten     experiment/ai (history rewritten; 3 commits from baseline no longer on branch)
Working tree  staged 0 → 1 · unstaged 1 → 3 · untracked 0 → 2
              newly dirty: notes.txt, src/api/validate.ts, src/auth/middleware.ts, …
              newly clean: docs/setup.md
```

## 11. Open Questions

- [OQ-01](../DECISIONS.md#open-technical-questions) — hook input fields and environment export mechanism.
- [OQ-04](../DECISIONS.md#open-technical-questions) — repository identity across paths.
- [OQ-09](../DECISIONS.md#open-technical-questions) — session boundaries for resumed Claude sessions.

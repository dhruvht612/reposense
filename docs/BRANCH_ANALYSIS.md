# Branch Analysis Semantics

| Field | Value |
|---|---|
| Status | Normative for the MVP. Implemented in `src/analyzers/branches.ts`. Scenario coverage beyond S-01 is pending ([TESTING.md §5](../TESTING.md#5-synthetic-repository-scenarios)). |
| Last updated | 2026-12-07 |
| Related | [PRD.md §10.2](../PRD.md#102-branch-intelligence) · [TECHNICAL_SPEC.md §7](../TECHNICAL_SPEC.md#7-git-subprocess-execution) · [DATA_MODEL.md §4.4](../DATA_MODEL.md#44-branch-information) · [TESTING.md](../TESTING.md) |

This document defines exactly what RepoSense means by *ahead*, *behind*, *diverged*, *synchronized*, *stale*, *orphaned* and *remote synchronization freshness*, which Git commands produce each value, and how edge cases are handled. Implementations and tests must follow these definitions; if Git behaves differently than described, fix this document first.

## 1. Purpose and Scope

Branch analysis answers, for each analyzed local branch:

1. How does it relate to its **upstream** (the branch it tracks)?
2. How does it relate to the **base ref** (the default branch)?
3. Is it **stale**, **merged**, **orphaned** (unrelated), or checked out in another worktree?
4. How old is the local copy of remote data that these answers rely on?

Branch analysis is computed entirely from the **local** repository. RepoSense never contacts a remote ([ADR-0003](decisions/0003-local-first-architecture.md), [ADR-0005](decisions/0005-read-only-by-default.md)).

## 2. Refs and Terminology

| Term | Meaning | Example |
|---|---|---|
| Local branch | `refs/heads/<name>` | `refs/heads/feature/auth` |
| Remote-tracking ref | `refs/remotes/<remote>/<name>`; a local snapshot of a remote branch, updated only by `fetch`, `pull` or `push` | `refs/remotes/origin/main` |
| Upstream | The ref configured by `branch.<name>.remote` + `branch.<name>.merge`, as reported by `%(upstream)` | `refs/remotes/origin/feature/auth` |
| Primary remote | The remote of the current branch's upstream; else `origin` if it exists; else the only remote if there is exactly one; else none | `origin` |
| Default branch | The repository's integration branch, detected per §3 | `main` |
| Base ref | The ref used for "vs. default" comparisons (§3.2) | `refs/remotes/origin/main` |
| Merge base | Best common ancestor, `git merge-base A B` | |

All branch names read from the repository are passed back to Git as **fully-qualified refs** (`refs/heads/…`) to avoid ambiguity with tags, paths or options.

## 3. Default Branch Detection

### 3.1 Strategy order

RepoSense tries these strategies in order and stops at the first that yields a ref that **exists**:

| # | Strategy | Git command | `source` | `confidence` |
|---|---|---|---|---|
| 1 | Configured override (`defaultBranch` in user or repository config) | `git rev-parse --verify --quiet refs/remotes/<primary>/<name>` or `refs/heads/<name>` | `config` | `high` |
| 2 | Primary remote's HEAD symref | `git symbolic-ref --quiet refs/remotes/<primary>/HEAD` → `refs/remotes/origin/main`; then verify the target exists | `remote-head` | `high` |
| 3 | Conventional name on primary remote: `main`, then `master` | `git for-each-ref` listing of `refs/remotes/<primary>/` (already loaded) | `conventional-name` | `medium` |
| 4 | Conventional local name: `main`, then `master` | listing of `refs/heads/` (already loaded) | `conventional-name` | `medium` (`low` if both `main` and `master` exist) |
| 5 | Git's `init.defaultBranch` setting, if that local branch exists | `git config --get init.defaultBranch` | `init-default-branch` | `low` |
| 6 | None | — | `unknown` | `none` |

When the result is `unknown`, branch-vs-default metrics are `null`, `mergedIntoDefault` is `null`, and finding `DEFAULT_BRANCH_UNKNOWN` tells the user how to configure `defaultBranch`.

Notes:

- `refs/remotes/origin/HEAD` is created by `git clone` and is **not** automatically updated when the remote's default branch changes (newer Git versions can update it during fetch depending on `remote.<name>.followRemoteHEAD` **[VERIFY version and default]**). It can therefore be outdated. RepoSense never runs `git remote set-head --auto`, because it contacts the remote and writes a ref.
- A dangling `origin/HEAD` (pointing to a deleted ref) fails the existence check and falls through to strategy 3.
- The reliability of this strategy is an open question ([DECISIONS.md, OQ-02](../DECISIONS.md#open-technical-questions)).

### 3.2 Base ref selection (Provisional)

Given default branch name `main`:

- If `baseRef` is `remote` (default) and `refs/remotes/<primary>/main` exists → base ref is `refs/remotes/<primary>/main`.
- Otherwise, if `refs/heads/main` exists → base ref is `refs/heads/main`.
- Otherwise → the remote-tracking ref, if any; else unknown.

Rationale: the remote-tracking ref reflects the last known shared state of `main`, which is what a feature branch will eventually merge into, even when the local `main` has not been updated. When the local default branch is behind its remote-tracking ref, finding `LOCAL_DEFAULT_BEHIND_REMOTE` is raised. This choice is tracked as [OQ-12](../DECISIONS.md#open-technical-questions).

## 4. Synchronization States

For a branch `B` compared with another ref `R` (its upstream, or the base ref):

- **ahead** = number of commits reachable from `B` but not from `R`.
- **behind** = number of commits reachable from `R` but not from `B`.

| State | Condition | Meaning |
|---|---|---|
| `synchronized` | ahead = 0 and behind = 0 | `B` and `R` point to the same commit. |
| `ahead` | ahead > 0 and behind = 0 | `B` has commits `R` lacks; `R` could fast-forward to `B`. |
| `behind` | ahead = 0 and behind > 0 | `R` has commits `B` lacks; `B` could fast-forward to `R`. |
| `diverged` | ahead > 0 and behind > 0 | Both have unique commits; integrating requires a merge or rebase. |
| `unrelated` | no merge base exists | `B` and `R` share no history ("orphaned", §10). Counts are not meaningful and are reported as the commit counts of each side. |

These states always describe **local refs**. When `R` is a remote-tracking ref, the state is "relative to the remote as of the last fetch", never relative to the actual remote (§8). User-facing text uses exactly these words.

Counting rules:

- Merge commits count as commits (Git's default `rev-list` behavior).
- Counts include every commit reachable on that side, not just first-parent history.
- In shallow clones counts may be lower than reality; finding `SHALLOW_REPOSITORY` is raised.
- Replace refs and grafts are honored as Git honors them by default (Git is the source of truth).

## 5. Computing Ahead and Behind

### 5.1 Branch inventory (one process)

```bash
git for-each-ref --format='%(refname)%00%(objectname)%00%(upstream)%00%(upstream:track,nobracket)%00%(committerdate:unix)%00%(worktreepath)' refs/heads/
git for-each-ref --format='%(refname)%00%(objectname)%00%(committerdate:unix)' refs/remotes/
```

(`%(worktreepath)` requires Git ≥ 2.23; RepoSense's minimum is 2.30.)

### 5.2 Upstream counts (no extra process)

`%(upstream:track,nobracket)` yields one of:

| Output | Interpretation |
|---|---|
| empty, `%(upstream)` empty | No upstream configured → state `none` |
| empty, `%(upstream)` set | Upstream exists and is `synchronized` |
| `ahead N` | `ahead` (N, 0) |
| `behind M` | `behind` (0, M) |
| `ahead N, behind M` | `diverged` (N, M) |
| `gone` | Upstream configured but ref missing → state `gone` |

As a cross-check (and as fallback if parsing fails), RepoSense may run:

```bash
git rev-list --left-right --count refs/heads/B...refs/remotes/origin/B
# output: "<ahead>\t<behind>"   (left side = B, right side = upstream)
```

### 5.3 Base counts

Preferred, Git ≥ 2.41 (capability-detected, **[VERIFY output format]**):

```bash
git for-each-ref --format='%(refname)%00%(ahead-behind:refs/remotes/origin/main)' refs/heads/
# per line: "<refname>\0<ahead> <behind>"
```

Fallback for older Git, one process per branch with bounded concurrency:

```bash
git rev-list --left-right --count --end-of-options refs/heads/B...refs/remotes/origin/main
```

Unrelated detection (only for branches whose counts look suspicious, i.e. both sides non-zero, or when the fallback is used):

```bash
git merge-base refs/heads/B refs/remotes/origin/main
# exit 1 with no output → no merge base → `unrelated`
```

### 5.4 Worked examples

```text
Ahead (feature is 2 ahead, 0 behind)        Behind (feature is 0 ahead, 3 behind)

  main     A---B                              main     A---B---C---D
                \                                      |
  feature        C---D                        feature  A

Diverged (feature 2 ahead, 2 behind)        Synchronized

  main     A---B---E---F                      main, feature   A---B
                \
  feature        C---D
```

| Example | Command | Output | State |
|---|---|---|---|
| Ahead | `git rev-list --left-right --count refs/heads/feature...refs/heads/main` | `2	0` | `ahead` |
| Behind | same | `0	3` | `behind` |
| Diverged | same | `2	2` | `diverged` |
| Synchronized | same | `0	0` | `synchronized` |

## 6. Upstream States

| State | Definition | Detection | Finding |
|---|---|---|---|
| `tracking` | Upstream configured and its ref exists locally. | `%(upstream)` non-empty, track not `gone` | — (sync findings for the current branch) |
| `none` | No upstream configured ("missing remote tracking branch"). | `%(upstream)` empty | `NO_UPSTREAM` (current branch with commits not in base) |
| `gone` | Upstream configured, but its ref does not exist locally — typically the remote branch was deleted and `fetch --prune` removed the remote-tracking ref, or the branch was never fetched. | `%(upstream:track)` = `gone` | `UPSTREAM_GONE` |

Notes:

- An upstream may be another **local** branch (`branch.<name>.remote = .`); it is treated like any other upstream, and remote freshness does not apply.
- A `gone` upstream does not prove the remote branch was deleted: it only means the local remote-tracking ref is missing. Messages say "upstream ref origin/x no longer exists locally".
- `gone` combined with `mergedIntoDefault: true` usually indicates a finished, merged branch that is safe for the user to review for cleanup; RepoSense only reports this, never deletes.

## 7. Stale Branches

- A local branch is **stale** when the committer date of its tip commit is older than `branches.staleDays` (default 30) days before the scan time.
- The default branch is never marked stale.
- Committer date is used (not author date) because rebasing or amending refreshes it, which reflects recent activity on the branch.
- Commits with future dates (clock skew) produce `ageDays = 0` and are not stale.
- Staleness says nothing about value; messages say "no commits for N days".

Source: `%(committerdate:unix)` from the inventory in §5.1.

## 8. Remote Synchronization Freshness

RepoSense cannot know the current state of a remote without contacting it, and it does not contact remotes. All remote comparisons are against **remote-tracking refs**, which are only as current as the last `fetch`/`pull` (or, for pushed branches, the last `push`).

### 8.1 Determining the last fetch time

- Basis: the modification time of `FETCH_HEAD`, which Git writes on every `fetch` and `pull`.
- `FETCH_HEAD` is a per-worktree pseudo-ref **[VERIFY]**: RepoSense checks `<commonDir>/FETCH_HEAD` and `<commonDir>/worktrees/*/FETCH_HEAD` and uses the most recent modification time, because remote-tracking refs are shared by all worktrees.
- Only file metadata is read (`stat`); the file's contents (which contain remote URLs) are not read.
- No `FETCH_HEAD` anywhere (e.g. fresh clone that was never fetched) → `lastFetchAt: null`, state `unknown`.

### 8.2 Freshness states

| State | Condition (defaults) | Finding |
|---|---|---|
| `fresh` | age ≤ `remote.freshHours` (24 h) | — |
| `aging` | 24 h < age ≤ `remote.staleDays` (7 d) | `REMOTE_REFS_AGING` (info) |
| `stale` | age > 7 d | `REMOTE_REFS_STALE` (warning) |
| `unknown` | no fetch time determinable, remotes exist | `REMOTE_FRESHNESS_UNKNOWN` (info) |

### 8.3 Limitations

- `FETCH_HEAD` time is repository-wide, not per remote or per branch. A fetch of `upstream` updates it even if `origin` was not fetched.
- `git push` updates remote-tracking refs for pushed branches without touching `FETCH_HEAD`.
- Editors and GUIs that auto-fetch keep `FETCH_HEAD` recent; this is correct behavior, not an error.
- Per-ref reflogs could give per-branch freshness; this is a **Future** refinement ([OQ-05](../DECISIONS.md#open-technical-questions)).

### 8.4 Wording rules (UX-003)

- Always: "…behind origin/main **as of the last fetch (3 days ago)**" or "Remote comparisons reflect local remote-tracking refs only."
- Never: "up to date with the remote", "in sync with GitHub", "the remote has no new commits".
- When freshness is `unknown`, say "time of last fetch unknown".
- `git fetch` may be suggested as a user action (`kind: user-action`); RepoSense never runs it.

## 9. Merged Branches

- `mergedIntoDefault` is `true` when the branch tip is reachable from the base ref:

  ```bash
  git for-each-ref --merged=refs/remotes/origin/main --format='%(refname)' refs/heads/
  ```

- Equivalent to base `ahead = 0`. A newly created branch with no commits of its own is therefore also `true`; messages say "has no commits that are not in main" rather than asserting a merge happened.
- **Not detected:** squash merges and rebase merges (the branch's commits are not ancestors of the base). Such branches show as `ahead`/`diverged`. Patch-ID based detection (`git cherry`) is Future (FR-106).
- **Newly merged since the last session** (session tracking): a branch whose baseline tip had `base_ahead > 0`, and whose baseline tip is now an ancestor of the current base ref:

  ```bash
  git merge-base --is-ancestor <baseline-tip> refs/remotes/origin/main   # exit 0 → merged
  ```

  This rule also classifies branches deleted after merging as "deleted (merged)".

## 10. Orphaned (Unrelated) Branches

- RepoSense uses **orphaned** in Git's sense: a branch that shares **no history** with the base ref (created with `git checkout --orphan`/`git switch --orphan`, or from an unrelated repository). It is reported with sync state `unrelated` and finding `BRANCH_UNRELATED`.
- Branches whose upstream was deleted are **not** called orphaned; they are `upstream: gone` (§6). Documentation and output must not mix these terms.
- Typical legitimate examples: `gh-pages`, documentation or asset branches. The finding is a warning only for the current branch; for others it is informational.

## 11. Worktrees and Checkout Locations

- `%(worktreepath)` (or `git worktree list --porcelain`) identifies branches checked out in other worktrees → `checkedOutIn`.
- Git refuses to check out a branch already checked out elsewhere, so a user (or agent) planning to switch to it is warned via `BRANCH_CHECKED_OUT_ELSEWHERE`.
- Worktrees whose directory is missing are reported as `prunable`; RepoSense never prunes them.
- Detailed worktree handling is an open question ([OQ-03](../DECISIONS.md#open-technical-questions)).

## 12. Edge Cases

| Case | Behavior |
|---|---|
| Detached HEAD | `head.branch` null; all local branches still analyzed; `compare` uses `HEAD`. Finding `DETACHED_HEAD` unless an operation (rebase, bisect) explains it. |
| Unborn branch / empty repository | No commits: branch list may be empty; comparisons skipped; finding `UNBORN_BRANCH`. Scan succeeds. |
| Current branch is the default branch | Base comparison is local `main` vs `origin/main` (if base ref is remote); reported via `LOCAL_DEFAULT_BEHIND_REMOTE` rather than `BRANCH_BEHIND_DEFAULT`. |
| No remotes | Upstream states are `none`; freshness not applicable; `NO_REMOTES` info; base ref is local default branch. |
| Several remotes | Primary remote chosen per §2; other remotes' refs are listed with `--remote` but not used as base. |
| Upstream on a non-primary remote (fork workflows) | Upstream sync uses the configured upstream, whatever its remote. |
| Branch name collides with a tag or path | Full refs are used throughout; no ambiguity. |
| Branch names differing only by case on case-insensitive filesystems | Reported as Git reports them; no case folding of ref names. |
| `origin/HEAD` dangling | Strategy 2 fails, detection continues (§3.1). |
| Shallow clone | Counts may be undercounts; `SHALLOW_REPOSITORY`; `unrelated` may be reported spuriously and is phrased "no common history found (shallow clone)". |
| More branches than `maxBranches` | Most recent tips first; current and default always included; `BRANCHES_TRUNCATED`. |
| Rebase in progress | HEAD is detached; the branch being rebased is identified from rebase state where possible and shown as `detail`. |
| Very large ahead/behind counts | Reported exactly (rev-list counts are exact); time bounded by timeouts. On timeout the branch's base sync is `null` and the scan is incomplete. |
| Future commit dates | Not stale; age 0. |

## 13. Command Summary

| Value | Command(s) | Interpretation |
|---|---|---|
| Local branches, upstreams, upstream counts, tip dates, worktree paths | `for-each-ref ... refs/heads/` (§5.1) | §5.2, §6, §7, §11 |
| Remote-tracking refs | `for-each-ref ... refs/remotes/` | §2, §3 |
| Default branch | `symbolic-ref --quiet refs/remotes/<r>/HEAD`, `config --get init.defaultBranch` | §3 |
| Base counts | `for-each-ref %(ahead-behind:<base>)` or `rev-list --left-right --count` | §5.3 |
| Merge base / unrelated | `merge-base A B` | §4, §10 |
| Merged | `for-each-ref --merged=<base>` | §9 |
| Ancestry (session) | `merge-base --is-ancestor A B` | §9 |
| Shallow | `rev-parse --is-shallow-repository` | §4 |
| Last fetch | `stat` of `FETCH_HEAD` files (no Git process) | §8 |

## 14. Open Questions

- [OQ-02](../DECISIONS.md#open-technical-questions) — reliability of default branch detection.
- [OQ-03](../DECISIONS.md#open-technical-questions) — worktree handling.
- [OQ-05](../DECISIONS.md#open-technical-questions) — per-remote/per-ref freshness.
- [OQ-12](../DECISIONS.md#open-technical-questions) — remote vs. local base ref.

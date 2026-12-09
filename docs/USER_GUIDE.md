# RepoSense User Guide

> **Implementation status:** v0.1.0. Everything in this guide works, except where a section or line is labelled **Planned** or **Partial**. RepoSense is not on the npm registry yet (§1). Current gaps: [ROADMAP.md § Status snapshot](../ROADMAP.md#status-snapshot).

RepoSense tells you what state your Git repository is in before you change it: which branch you are on, what is uncommitted, which branches are behind or diverged from the default branch, what changed recently, and what changed since your last session. It only reads your repository; it never changes it.

## 1. Install

From source (works today):

```bash
git clone https://github.com/dhruvht612/reposense.git
cd reposense
npm ci && npm run build && npm link
reposense --version
```

From the GitHub release:

```bash
npm install -g https://github.com/dhruvht612/reposense/releases/download/v0.1.0/reposense-0.1.0.tgz
```

From the npm registry (**Planned**): `npm install -g reposense`.

Requirements: Node.js ≥ 22.13, Git ≥ 2.30. Full instructions and alternatives: [INSTALLATION.md](INSTALLATION.md).

## 2. Initialize

There is no `init` step. RepoSense:

- works in any Git repository immediately;
- creates its home directory and database automatically the first time a scan is recorded ([TECHNICAL_SPEC.md §11.1](../TECHNICAL_SPEC.md#111-reposense-home));
- needs no configuration. Optional settings live in `<RepoSense home>/config.json` and, per repository, `.reposense.json` ([TECHNICAL_SPEC.md §11](../TECHNICAL_SPEC.md#11-configuration-management)).

If your repository's default branch is not detected correctly, set it in `<worktree root>/.reposense.json`:

```json
{ "defaultBranch": "develop" }
```

For Claude Code, run the one-time installation in [§8](#8-use-the-claude-code-integration).

## 3. Scan a Repository

```bash
cd ~/src/acme-app
reposense scan
```

Read the report top to bottom:

| Section | What it tells you |
|---|---|
| HEAD | Current branch and commit, and how it relates to its upstream |
| Default branch | Which branch RepoSense treats as `main`, and how it decided |
| Remote data | When remote-tracking refs were last updated (see §4.3) |
| Operation | Whether a merge, rebase, cherry-pick, revert or bisect is in progress |
| Working tree | Staged, unstaged, untracked and conflicted files |
| Findings | Things worth your attention, most severe first |
| Branches | Synchronization of local branches |
| Recent commits | What happened on your branch recently |
| Since last session | What changed since the previous recorded scan |

Other formats:

```bash
reposense scan --json             # for scripts
reposense scan --format markdown  # for notes or issues
reposense scan --format claude    # compact text for AI agents
```

Every `reposense scan` is recorded for session tracking. Use `--no-record` to skip that.

For a quick look at only your current branch and uncommitted work (no branch-wide analysis, nothing recorded):

```bash
reposense status
```

### 3.1 Web dashboard

```bash
reposense dashboard                 # current repository
reposense dashboard ~/src/a ~/src/b # several repositories
```

It prints a URL such as `http://127.0.0.1:4317/#token=…`. Open it in your browser; press Ctrl+C to stop. The dashboard listens only on `127.0.0.1`, requires the one-time token printed at start, and is read-only, like the CLI. Pages: overview, branches, history, changes and recorded sessions. Options: `--port <n>` (`0` picks a free port), `--no-record`. Details: [CLI_REFERENCE.md](CLI_REFERENCE.md), [ADR-0006](decisions/0006-local-web-dashboard.md).

## 4. Understand Branch Analysis

```bash
reposense branches
```

### 4.1 Two comparisons per branch

- **Upstream** — your branch vs. the branch it tracks (for example `origin/feature/auth`). Tells you about unpushed or unpulled commits.
- **Default branch** — your branch vs. the base ref (usually `origin/main`). Tells you whether your branch is out of date with the main line of work.

### 4.2 Status words

| Status | Meaning | Typical action (yours to take) |
|---|---|---|
| `synchronized` | Same commit | Nothing |
| `ahead` | You have commits the other side lacks | Push or open a PR |
| `behind` | The other side has commits you lack | Pull, merge, or rebase |
| `diverged` | Both sides have unique commits | Merge or rebase, expect conflicts |
| `unrelated` | No shared history (orphaned branch) | Usually intentional (e.g. `gh-pages`) |
| `no upstream` | Branch was never pushed / has no tracking | Push with `-u` if you want to share it |
| `gone` | Tracked remote branch no longer exists locally | Often merged and deleted remotely; review for cleanup |
| `stale` | No commits for 30+ days | Review whether the branch is still needed |

Exact definitions: [BRANCH_ANALYSIS.md](BRANCH_ANALYSIS.md).

### 4.3 Remote freshness

RepoSense does not contact remotes. "Behind origin/main" means behind your **local copy** of `origin/main` as of your last `git fetch`. Every report shows when that was:

| Freshness | Meaning |
|---|---|
| fresh | Fetched within 24 hours |
| aging | 1–7 days ago |
| stale | More than 7 days ago |
| unknown | No fetch recorded (e.g. never fetched since cloning) |

Run `git fetch` yourself when you need current remote data. RepoSense will never do it for you.

## 5. Compare Branches

```bash
reposense compare main                 # current branch vs main
reposense compare main feature/billing # feature/billing vs main
reposense compare origin/main main     # is local main behind origin/main?
```

The output lists commits only on each side, the merge base, and the files changed since the merge base, which is what a merge would bring in.

## 6. Inspect Commit History

```bash
reposense history                      # last 7 days on the current branch
reposense history --since 2w --all     # two weeks, all local branches
reposense history --since 2026-12-01 --stat
```

Durations: `m` minutes, `h` hours, `d` days, `w` weeks.

## 7. Review Session Changes

```bash
reposense since-last-session
```

Shows what changed since the last recorded scan of this worktree from a different session: new and deleted branches, branches whose tip changed, HEAD changes, working-tree changes and whether you fetched since.

A branch whose tip changed is reported as *advanced* (with the number of new commits) or *rewritten* (force-push, rebase, reset), using Git ancestry. Each rewritten branch also raises a `HISTORY_REWRITTEN` warning. Branches newly merged into the default branch are listed.

What counts as a session:

- In Claude Code: one Claude Code session.
- In a plain terminal: each recorded `reposense scan`.
- Custom: set `REPOSENSE_SESSION_ID` to group commands into one session.

Details: [SESSION_TRACKING.md](SESSION_TRACKING.md).

## 8. Use the Claude Code Integration

Install it as a Claude Code plugin (the skill is then `/reposense:reposense`):

```text
/plugin marketplace add dhruvht612/reposense
/plugin install reposense@reposense
```

Or, from an npm or source install:

```bash
reposense install claude         # adds a SessionStart hook and the /reposense skill
reposense install claude --dry-run
```

Then, in Claude Code:

- **Automatically:** at the start of each session Claude receives a short RepoSense summary of the repository you opened.
- **On demand:** type `/reposense`, optionally followed by a question:

  ```text
  /reposense
  /reposense which branches are behind main?
  /reposense what changed since my last session?
  ```

Status: verified in a real Claude Code session on Windows; macOS and Linux checks are pending ([CLAUDE_INTEGRATION.md §10](CLAUDE_INTEGRATION.md#10-verification-checklist)). On Windows, `REPOSENSE_SESSION_ID` reaches commands Claude runs in Bash, not in PowerShell.

Privacy: the summary becomes part of your Claude Code conversation (branch names, commit subjects, author names, file paths and counts). Set `REPOSENSE_DISABLE=1` to switch the hook off temporarily. To remove it, run `reposense uninstall claude`, or for the plugin turn off `enabled` or disable the plugin in `/plugin`.

Details and safety rules: [CLAUDE_INTEGRATION.md](CLAUDE_INTEGRATION.md).

## 9. Findings Reference

Findings have a code, a severity (`info`, `warning`, `critical`) and often a suggested command. Suggested commands are either read-only inspections or clearly marked as actions you may choose to take. The full list is in [DATA_MODEL.md §7](../DATA_MODEL.md#7-risk-findings).

## 10. What RepoSense Never Does

RepoSense never resets, cleans, deletes branches, checks out, merges, rebases, commits, stages, stashes, fetches, pulls or pushes. See [SECURITY.md §2](../SECURITY.md#2-read-only-by-default-behavior).

## 11. Getting Help

- Problems: [TROUBLESHOOTING.md](TROUBLESHOOTING.md)
- Command details: [CLI_REFERENCE.md](CLI_REFERENCE.md)
- Bugs and ideas: see [CONTRIBUTING.md §9](../CONTRIBUTING.md#9-reporting-issues)

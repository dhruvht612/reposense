# RepoSense — Testing Strategy

| Field | Value |
|---|---|
| Status | Approved baseline for MVP. No tests exist yet. |
| Last updated | 2026-12-06 |
| Related | [PRD.md §17](PRD.md#17-acceptance-criteria) · [AGENTS.md §9](AGENTS.md#9-testing-requirements) · [docs/BRANCH_ANALYSIS.md](docs/BRANCH_ANALYSIS.md) · [SECURITY.md §17](SECURITY.md#17-security-requirements-traceability) |

## 1. Goals and Principles

1. **Correctness against real Git.** Analyzer results are verified against real Git behavior in synthetic repositories, not mocks.
2. **Read-only guarantee is tested, not assumed.** Every command, in every scenario, must leave the repository byte-for-byte unchanged.
3. **Every MVP acceptance criterion has a test** whose name contains its `AC-xxx` ID.
4. **Deterministic and isolated.** Tests never depend on the developer's Git configuration, clock, locale, or network.
5. **Cross-platform by default.** The same suite runs on Windows, macOS and Linux.

## 2. Test Layers

| Layer | Scope | Git | Speed | Location |
|---|---|---|---|---|
| Unit | Pure functions: parsers, classifiers, redaction, sanitization, formatters, config merge, duration parsing, settings merge | No (fixtures) | ms | `tests/unit/` |
| Integration | Analyzers, core use cases, session diffing, storage, Git runner | Real Git in temp repos | 10–500 ms | `tests/integration/` |
| CLI | The built binary: arguments, exit codes, stdout/stderr separation, formats | Real Git | 100 ms–2 s | `tests/cli/` |
| Contract | JSON schema compatibility, Claude hook protocol fixtures | No | ms | `tests/contract/` |
| Performance | Benchmarks against reference repositories | Real Git | seconds | `tests/bench/` |

## 3. Tooling and Layout

- **Vitest** for all layers (`vitest run`, `vitest bench`), coverage via `@vitest/coverage-v8`.
- Integration and CLI tests run with limited parallelism (Vitest `pool: 'forks'`) because they spawn processes.
- Test helpers in `tests/helpers/`:
  - `createRepo()` — synthetic repository builder (§5.1);
  - `fingerprint()` — read-only guard snapshot (§4.6);
  - `runCli()` — runs `node dist/cli/index.js` with a controlled environment and captures stdout, stderr, exit code;
  - `fakeClock()` — injects "now" into core for staleness/freshness tests.
- Captured Git output fixtures for parsers live in `tests/fixtures/git/` with the Git version they were captured from.

### 3.1 Isolation environment

Every test process that runs Git uses:

```text
GIT_CONFIG_NOSYSTEM=1
GIT_CONFIG_GLOBAL=<tmp>/gitconfig     # user.name, user.email, init.defaultBranch=main,
                                      # core.autocrlf=false, commit.gpgsign=false
HOME / USERPROFILE=<tmp>/home
REPOSENSE_HOME=<tmp>/reposense-home
GIT_AUTHOR_DATE / GIT_COMMITTER_DATE  # set per commit by the builder
LC_ALL=C, TZ=UTC
NO_COLOR=1                            # unless a test asserts color
```

No test may touch the real RepoSense home, real Claude settings, or the RepoSense source repository's own Git state.

## 4. Test Types

### 4.1 Unit testing

| Area | Examples |
|---|---|
| Parsers | `status --porcelain=v2 -z` (renames, conflicts all 7 unmerged codes, submodules, unicode paths, paths with newlines); `for-each-ref` with `%00` fields and `upstream:track` variants (`ahead N`, `behind M`, `ahead N, behind M`, `gone`, empty); `worktree list --porcelain`; `log -z` formats |
| Classifiers | sync status from (ahead, behind, hasMergeBase); stale; freshness state boundaries (exactly 24 h, exactly 7 d) |
| Validation | refs (valid, leading `-`, control chars, ranges, 256 chars), durations (`0d` invalid, `99999d` invalid, ISO dates), integers |
| Redaction | each secret pattern positive/negative; URL userinfo; idempotence |
| Sanitization | ANSI CSI, OSC 8 hyperlinks, OSC 0 title, C1 controls, fake `</reposense-context>` |
| Formatters | snapshot tests per format for representative reports; Claude budget truncation order; Markdown escaping |
| Config | precedence; repository config key restrictions; invalid keys named in errors |
| Runner | allowlist accepts each permitted form and rejects each forbidden subcommand and write forms (`symbolic-ref A B`, `config key value`, `worktree add`, `remote add`) |
| Settings merge | install/uninstall merge on fixture `settings.json` files |

### 4.2 Integration testing

Each scenario in §5 is built with real Git; analyzers and core are run against it; results are compared with expected values and, where applicable, with direct Git output (e.g. `rev-list --left-right --count`). Runner hardening tests use hostile `.git/config` (§4.7).

### 4.3 CLI testing

For each command in [TECHNICAL_SPEC.md §6](TECHNICAL_SPEC.md#6-command-definitions):

- Help output exists; unknown options → exit 2.
- Every format produces output; `--json` output parses and validates against the schema.
- stdout contains only the report; logs appear only on stderr (`--verbose`, `--debug`).
- Exit codes for each documented error case ([TECHNICAL_SPEC.md §5.2](TECHNICAL_SPEC.md#52-exit-codes)).
- `--json` fatal errors are emitted as JSON error objects.
- `NO_COLOR`, non-TTY and `--no-color` remove ANSI codes.

### 4.4 Claude hook testing

| Test | Expectation |
|---|---|
| Valid SessionStart input in a repository | One JSON object on stdout with `hookSpecificOutput.hookEventName = "SessionStart"` and `additionalContext` containing `<reposense-context`; exit 0 (AC-026). |
| `source` = startup / resume / clear / compact | Recording and baseline per [docs/SESSION_TRACKING.md §3.1](docs/SESSION_TRACKING.md#31-claude-code); compact records nothing. |
| `cwd` outside a repository | No stdout; exit 0. |
| Invalid JSON / oversized stdin / missing fields | No stdout or minimal; exit 0. |
| `REPOSENSE_DISABLE=1` | No stdout; exit 0. |
| Git delayed (fake slow `git` wrapper via `REPOSENSE_GIT_PATH`) | Exit 0 within `budget + 500 ms`; `complete="false"` (AC-027). |
| Database unwritable | Context without session section; exit 0. |
| Context budget | Output length ≤ `claude.maxChars`; truncation note present when truncated. |
| Prompt-injection text in commit subject / branch name | Sanitized; cannot close the context block. |
| Protocol fixtures | Contract tests on recorded example inputs/outputs; updated when [docs/CLAUDE_INTEGRATION.md §10](docs/CLAUDE_INTEGRATION.md#10-verification-checklist) verification changes the protocol. |
| Installer | Empty/missing settings; settings with other hooks; settings with other `SessionStart` hooks; invalid JSON (abort, exit 6, file unchanged); idempotent double install; `--dry-run` writes nothing; backup created; symlinked target refused; existing foreign `SKILL.md` not overwritten (AC-029). |
| Uninstaller | Removes only RepoSense entries; keeps foreign entries; keeps modified skill; nothing installed → exit 0 with message (AC-030). |
| Manual smoke test (release) | Real Claude Code on each OS: hook context visible in a new session; `/reposense` works. Recorded in the release checklist. |

### 4.5 Session tracking tests

| Test | Expectation |
|---|---|
| First recorded scan | Creates repository, worktree, session, scan, `scan_refs` rows (AC-017). |
| `--no-record` / `REPOSENSE_NO_RECORD=1` | No database file created. |
| Session diff scenario S-17 | Exactly the documented differences (AC-018). |
| No baseline | `status: no-baseline`, exit 0 (AC-019). |
| Baseline commit garbage-collected (simulate: rewrite + `git reflog expire --expire=now --all && git gc --prune=now` in the fixture) | `rewritten`, `newCommits: null`, note present. |
| Worktrees | Baselines separate per worktree; shared ref changes visible from both. |
| `REPOSENSE_SESSION_ID` linking | CLI call joins hook-created session; baseline is the previous session. |
| Concurrent writers | Two processes recording simultaneously both succeed or one skips cleanly; no corruption. |
| Retention | Scans beyond limits pruned; baseline in use preserved (AC-020). |
| Migrations | Each migration applied to a fixture DB of the previous version; newer-version DB → session features skipped with warning; corrupt DB → renamed and recreated. |
| Data minimization | Test greps the DB file bytes for commit subjects, emails and file contents from the fixture: none found (AC-017). |

### 4.6 Read-only guard tests

For every scenario in §5 and every analysis command (`scan` in all formats, `status`, `branches`, `compare`, `history`, `since-last-session`, `hook claude-session-start`):

1. `before = fingerprint(repo)`.
2. Run the command.
3. `after = fingerprint(repo)`; assert `after` equals `before` (AC-032).

`fingerprint` captures: SHA-256 and mtime of every file under the Git directory and common directory (including `index`, `HEAD`, `refs/**`, `packed-refs`, `config`, `logs/**`, `objects/**`, `worktrees/**`, `FETCH_HEAD`), the stash ref, and SHA-256 + mtime of every working-tree file. Any difference fails the test with a list of changed paths.

The guard also wraps the Git runner in tests to record every invocation and asserts each matches the allowlist.

### 4.7 Security tests

| Test | Setup | Expectation |
|---|---|---|
| fsmonitor | `.git/config`: `core.fsmonitor = <script that writes a marker file>` | Marker never created during any command. |
| pager | `core.pager = <marker script>` | Not executed. |
| external diff / textconv | `diff.external`, `diff.x.textconv` + `.gitattributes` | Not executed. |
| showSignature | `log.showSignature = true`, `gpg.program = <marker script>` | Not executed. |
| Fake git in repo | `git` / `git.exe` / `git.cmd` placed in the repository root; cwd = repository | Not executed. |
| Inherited `GIT_DIR` | Parent environment sets `GIT_DIR` to another repository | Analysis targets the `--cwd` repository. |
| Unreachable remote | Remote URL `https://203.0.113.1/x.git` (TEST-NET) | No connection attempted; commands succeed (AC-034). |
| Hostile names | Branch `$(touch x)`, branch with ANSI escapes, commit subject with OSC 8 link | No execution; sanitized output. |
| Credential URL | `https://user:ghp_xxx@host/r.git` | Not present in any output, log or DB. |
| Malicious `.reposense.json` | Keys outside the allowed set; symlinked file; 10 MB file | Rejected with clear error / ignored per spec. |
| `safe.directory` | Repository owned by another user (POSIX CI only) | Git's refusal surfaced as an error; no override. |

### 4.8 Dashboard API tests

Run in-process against a server started on an ephemeral loopback port, with synthetic repositories:

| Test | Expectation |
|---|---|
| Bound address | `server.address().address` is `127.0.0.1` (AC-045). |
| Token | Missing or wrong `Authorization` → 401 with no repository data (AC-046). |
| Host / Origin | `Host: evil.example:<port>` → 403; `Origin: https://evil.example` → 403; no `Access-Control-Allow-Origin` on any response (AC-047). |
| Validation | Unknown repository ID → 404; unknown query parameter, path-like value or invalid ref → 400 with `E_INVALID_INPUT` (AC-048). |
| Rate limit | Two `POST /api/scan` in quick succession → second is 429 (AC-049). |
| Headers and static files | CSP, `nosniff`, `no-referrer`, `DENY` on every response; `/../package.json` never returns the file (AC-050). |
| Data parity | `/api/scan` data equals `scanRepository` output for the same repository (AC-051). |
| Sessions | Two dashboard scans with a commit in between appear in `/api/sessions` under one `dashboard` session; the diff shows the advanced ref (AC-054). |
| Read-only | The read-only guard fingerprint is unchanged after exercising every route (AC-032). |

### 4.9 Frontend tests

Vitest with jsdom and Testing Library (`web/src/**/*.test.tsx`). The fixture `web/src/test-fixtures.json` is real `--json` output of the shipped CLI for a one-commit repository, with paths replaced by `/repo/demo`. Only test files import it; the app bundle never includes it, and `web/src/styles.css` excludes test files from Tailwind's class scan so they cannot change the shipped CSS.

jsdom has no layout engine, so the 375 px check (AC-056) inspects markup: no element asks for more than 375 px, and every table sits inside its own `overflow-x` container. A real-browser check is a release task.

| Test | Expectation |
|---|---|
| Rendering | Overview renders the repository name, branch, health metrics and findings from a fixture report (AC-051). |
| States | Every page renders loading (skeleton), empty and error states (AC-056). |
| Branch filtering | Status filter and search produce exactly the matching branches (AC-052). |
| Status badges | Every status badge contains a text label, not only color (UX-010). |
| API client | Sends `Authorization` header; surfaces API error codes as error states. |

## 5. Synthetic Repository Scenarios

### 5.1 Builder

```ts
const repo = await createRepo({ defaultBranch: 'main' });           // git init in a temp dir
await repo.commit('initial', { 'README.md': '# demo\n' });          // deterministic dates
const origin = await repo.addBareRemote('origin');                  // bare repo in temp dir, file path URL
await repo.push('origin', 'main', { setUpstream: true });
await repo.git('remote', 'set-head', 'origin', 'main');             // creates refs/remotes/origin/HEAD locally
await repo.checkoutNew('feature/a');
await repo.commit('feature work', { 'src/a.ts': 'export {}\n' });
```

Builder operations may run any Git command — **only test fixtures mutate repositories**. Large histories are generated with `git fast-import` for speed.

### 5.2 Scenarios

| ID | Scenario | Construction |
|---|---|---|
| S-01 | Clean repository | `main` with 3 commits, pushed to `origin`, upstream set, `origin/HEAD` set. |
| S-02 | Dirty repository | S-01 + 2 modified tracked files, 1 deleted tracked file (unstaged). |
| S-03 | Staged changes | S-01 + 1 staged modification, 1 staged new file, 1 staged rename, plus 1 file both staged and further modified. |
| S-04 | Untracked files | S-01 + 3 untracked files (one in a new directory, one ignored by `.gitignore`). |
| S-05 | Branch ahead | `feature` 2 commits ahead of `origin/feature` and of `origin/main`. |
| S-06 | Branch behind | `origin/main` 3 commits ahead of local `feature` (pushed from a second clone, then fetched). |
| S-07 | Diverged branches | `feature` 2 ahead / 2 behind `origin/main`; also local `feature` diverged from `origin/feature` after a force-push from another clone. |
| S-08 | Missing remote / no upstream | (a) repository with no remotes; (b) local branch never pushed (no upstream). |
| S-09 | Deleted remote-tracking branch | `feature` tracks `origin/feature`; branch deleted on the bare remote; `git fetch --prune` in fixture → upstream `gone`. |
| S-10 | Detached HEAD | `git checkout --detach HEAD~1`. |
| S-11 | Empty repository | `git init` with no commits; also an unborn branch after `git checkout --orphan` with nothing committed. |
| S-12 | Merge in progress | Conflicting edits on `main` and `feature`; `git merge feature` stops with conflicts. |
| S-13 | Rebase in progress | Conflicting rebase stopped (`rebase-merge`), plus an `am`-style (`rebase-apply`) variant; plus cherry-pick, revert and bisect variants for FR-005. |
| S-14 | Multiple worktrees | Main worktree on `main`; linked worktree on `feature/a` (dirty); a third worktree whose directory was deleted (prunable); a detached worktree. |
| S-15 | Large commit history | 100,000 commits on `main` via fast-import (integration); 120 branches for cap tests; perf repos in §9. |
| S-16 | Invalid Git repository | (a) plain directory; (b) bare repository; (c) directory with a corrupt `.git` file pointing nowhere; (d) `--cwd` that does not exist. |
| S-17 | Session comparisons | Record baseline; then: 2 commits to `origin/main` (fetched), create `b`, delete `c` (merged), force-rewrite `d`, merge `e` into `main` and push, modify 2 files, clean 1 file; run `since-last-session`. |
| S-18 | Unrelated history | Branch created with `--orphan` and committed. |
| S-19 | Stale branches | Branches with tip committer dates 29, 30, 31, 400 days old, and one in the future. |
| S-20 | Default-branch variants | `origin/HEAD` → `develop`; dangling `origin/HEAD`; only `master`; both `main` and `master`; no remote and `init.defaultBranch=trunk`; nothing recognizable. |
| S-21 | Remote freshness | `FETCH_HEAD` absent; mtime 1 h, 3 d, 10 d old; `FETCH_HEAD` only in a linked worktree. |
| S-22 | Shallow clone | `git clone --depth 1` from a fixture remote. |
| S-23 | Unicode and special paths | Paths with spaces, unicode, leading `-`, newline (POSIX only), very long paths (Windows `core.longpaths`). |
| S-24 | File overlap (MVP-should) | Current branch and another branch both modify `src/a.ts`; another worktree has `src/a.ts` dirty. |

## 6. Test Matrix

Expected outcomes per scenario. "All guard" = read-only guard passes for all commands.

| ID | Key expected outcomes | Findings expected | Commands exercised | AC |
|---|---|---|---|---|
| S-01 | `workingTree.clean = true`; `head.branch = main`; upstream `synchronized`; default `main` via `remote-head`/`high` | none above `info` | all | AC-002, AC-003, AC-032 |
| S-02 | unstaged 2 modified + 1 deleted; counts equal `git status --porcelain=v2` | `WORKING_TREE_DIRTY` | scan, status | AC-004 |
| S-03 | staged counts incl. rename with `previousPath`; file in both staged and unstaged lists; line stats equal `diff --cached --numstat` / `diff --numstat` | `WORKING_TREE_DIRTY` | scan, status | AC-004 |
| S-04 | 2 untracked entries: the plain file and the new directory as `dir/` (Git's `normal` mode collapses untracked directories); ignored file excluded; `--no-untracked` → `untrackedScanned = false`, count `null` in DB | `UNTRACKED_FILES` | scan, status | AC-004 |
| S-05 | upstream `ahead` (2,0); base `ahead` (2,0) | `CURRENT_AHEAD_UPSTREAM` | scan, branches, compare | AC-008 |
| S-06 | base `behind` (0,3) | `BRANCH_BEHIND_DEFAULT` (warning) | scan, branches, compare | AC-008 |
| S-07 | base `diverged` (2,2); upstream `diverged` | `BRANCH_BEHIND_DEFAULT`, `CURRENT_DIVERGED_UPSTREAM` | scan, branches, compare | AC-008, AC-011 |
| S-08 | (a) `NO_REMOTES`, base ref local `main`, freshness not applicable; (b) upstream `none` | `NO_REMOTES`; `NO_UPSTREAM` | scan, branches | AC-010 |
| S-09 | upstream `gone`, `sync = null` | `UPSTREAM_GONE` | scan, branches | AC-010 |
| S-10 | `detached = true`, `branch = null`, full `oid`; branches still listed; `compare main` works | `DETACHED_HEAD` | scan, status, compare | AC-002 |
| S-11 | `unborn = true`; scan exits 0; no branch comparisons; history empty | `UNBORN_BRANCH` | all | AC-002 |
| S-12 | `operation.state = merge`; conflicted paths listed | `OPERATION_IN_PROGRESS`, `MERGE_CONFLICTS` | scan, status | AC-005 |
| S-13 | `operation.state = rebase` (and cherry-pick/revert/bisect variants) | `OPERATION_IN_PROGRESS` | scan, status | AC-005 |
| S-14 | all worktrees listed; prunable flagged; `checkedOutIn` set; per-worktree baselines | `BRANCH_CHECKED_OUT_ELSEWHERE` where relevant | scan, branches, since-last-session | AC-006 |
| S-15 | caps honored (`branchesSkipped = 70` with 120 branches); history `--max-count` honored; memory bounded | `BRANCHES_TRUNCATED` | scan, branches, history | AC-014, AC-015 |
| S-16 | (a)(c)(d) exit 3; (b) exit 3 with bare message; hook: no output, exit 0 | — | all, hook | AC-001, AC-027 |
| S-17 | exactly: `main` advanced by 2 (+ merge), `b` added, `c` deleted (merged), `d` rewritten, `e` newly merged; working-tree path deltas | `HISTORY_REWRITTEN` | since-last-session, scan, hook | AC-018, AC-019 |
| S-18 | base `unrelated`, no merge base | `BRANCH_UNRELATED` | branches, compare | AC-013 |
| S-19 | stale exactly for 31 and 400 days; future-dated not stale; default branch never stale | `STALE_BRANCH` | branches | AC-009 |
| S-20 | `source`/`confidence` per [BRANCH_ANALYSIS.md §3](docs/BRANCH_ANALYSIS.md#3-default-branch-detection); unknown case → `null` | `DEFAULT_BRANCH_UNKNOWN` (last case) | scan, branches | AC-003 |
| S-21 | `unknown` / `fresh` / `aging` / `stale`; linked-worktree `FETCH_HEAD` counted | `REMOTE_FRESHNESS_UNKNOWN`, `REMOTE_REFS_AGING`, `REMOTE_REFS_STALE` | scan, branches | AC-007 |
| S-22 | `shallow = true` | `SHALLOW_REPOSITORY` | scan | — |
| S-23 | paths round-trip exactly in JSON; sanitized in terminal | — | scan, status, compare | AC-004 |
| S-24 | overlap listed with branch and worktree | `FILE_OVERLAP` | scan | AC-016 |
| all | read-only guard; allowlist-only Git invocations | — | all | AC-032 |

## 7. Cross-Platform Testing

CI matrix (GitHub Actions or equivalent):

| OS | Node.js | Git |
|---|---|---|
| ubuntu-latest | 22, 24 (+ 26 when LTS) | runner default **and** 2.30.x (minimum, built or installed from archive) |
| macos-latest | 22, 24 | runner default |
| windows-latest | 22, 24 | Git for Windows (runner default) |

Platform-specific tests:

- Windows: drive-letter case, backslash paths in `--cwd`, `core.longpaths`, fake `git.exe`/`git.cmd` in cwd, process kill on timeout, CRLF in any text output, `%LOCALAPPDATA%` home resolution.
- macOS: case-insensitive path identity; `/private/var` vs `/var` realpath differences in temp directories.
- Linux: case-sensitive identity; file permission tests (`0700`/`0600`).
- WSL: manual verification before release ([DECISIONS.md, OQ-06](DECISIONS.md#open-technical-questions)).
- SQLite: `node:sqlite` loads on every matrix cell without printing its `ExperimentalWarning` (asserted through the plugin bundle in `tests/integration/plugin.test.ts`); a test simulates a load failure and asserts graceful degradation (not yet written).

## 8. Regression Testing

- Every bug fix adds a test that fails without the fix, named `regression: <issue #> <summary>`.
- Formatter snapshot tests guard output changes; snapshot updates require a reviewer to confirm the change is intended.
- JSON schema contract test compares the generated schema with the committed schema for `schemaVersion 1.x`; removals or type changes fail unless the major version changes (AC-022).
- Captured Git-output fixtures are re-captured with new Git releases periodically; parser changes must keep old fixtures passing.
- Performance benchmarks fail CI if p95 regresses more than 20 % against the stored baseline on Linux.

## 9. Performance Testing

Reference repositories (generated deterministically by `tests/bench/generate.ts` and cached in CI):

| Name | Commits | Local branches | Remote refs | Tracked files | Dirty files |
|---|---|---|---|---|---|
| small | 1,000 | 10 | 10 | 500 | 5 |
| medium | 50,000 | 100 | 100 | 20,000 | 50 |
| large | 1,000,000 | 500 | 500 | 200,000 | 500 |

Measurements (`vitest bench`, ≥ 10 iterations after warm-up, report p50/p95): `scan`, `status`, `branches`, hook end-to-end, `reposense --version` cold start, peak RSS. Budgets: [TECHNICAL_SPEC.md §13](TECHNICAL_SPEC.md#13-performance-requirements). Hook budget compliance is also tested with an artificially slow Git wrapper (§4.4).

The large repository is run nightly rather than on every pull request.

## 10. Coverage and Acceptance

- Line coverage ≥ 85 % for `src/git`, `src/analyzers`, `src/core`, `src/session` (NFR-009); ≥ 70 % overall. Coverage is a floor, not a goal.
- `tests/unit/project-rules.test.ts` lists every `AC-xxx` in [PRD.md §17](PRD.md#17-acceptance-criteria) and fails if one is referenced by no test in `tests/` or `web/src/` and is not in `tests/acceptance-pending.json`, or if a pending one is already tested. The pending list must be empty for a release.
- The same file checks the runtime dependency list (AC-039), that the lint boundary rule fires for every core directory (AC-040), and that the coverage thresholds are configured and run in CI (AC-037).
- Coverage thresholds live in `vitest.config.ts` and CI runs `npm run test:coverage`. CLI tests run the shipped bundle in a subprocess, which coverage does not instrument, so the gated modules also need in-process tests.
- Release requires the full matrix green ([PRD.md §21](PRD.md#21-release-criteria-v010)).

## 11. CI Pipeline

```mermaid
flowchart LR
    A["Push or pull request"] --> B["npm ci"]
    B --> C["lint and typecheck"]
    C --> D["unit and contract tests"]
    D --> E["build"]
    E --> F["integration and CLI tests (OS x Node matrix)"]
    F --> G["coverage and AC traceability check"]
    G --> H["npm audit (runtime deps)"]
    E --> W["web build and frontend tests"]
    F --> I["benchmarks small and medium (Linux)"]
    J["Nightly"] --> K["large repo benchmarks and minimum Git version job"]
```

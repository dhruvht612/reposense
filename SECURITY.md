# RepoSense — Security and Privacy

| Field | Value |
|---|---|
| Status | Normative for all RepoSense code. Nothing described here is implemented yet. |
| Last updated | 2026-12-06 |
| Related | [ADR-0005 Read-only by default](docs/decisions/0005-read-only-by-default.md) · [TECHNICAL_SPEC.md §7](TECHNICAL_SPEC.md#7-git-subprocess-execution) · [ARCHITECTURE.md §14](ARCHITECTURE.md#14-security-in-the-architecture) · [AGENTS.md](AGENTS.md) |

To report a vulnerability, see [§18](#18-reporting-a-vulnerability).

---

## 1. Scope and Principles

RepoSense runs automatically at the start of Claude Code sessions, in whatever repository the user opens. It must therefore be safe to run against repositories the user does not fully trust, and it must never damage the user's work.

Principles:

1. **Read-only.** RepoSense observes Git state; it never changes it.
2. **Least capability.** One component may spawn processes; it may only run an allowlist of read-only Git invocations.
3. **Untrusted input.** Everything that comes from a repository — config, branch names, commit messages, file paths — is untrusted data.
4. **Local and private.** No network access, no telemetry, minimal stored data.
5. **Explicit consent for changes outside RepoSense's own directory.** Only `install`/`uninstall` write elsewhere, and only when the user runs them.

## 2. Read-Only-by-Default Behavior

RepoSense must **never automatically**:

| Prohibited operation | Examples of forbidden commands |
|---|---|
| Reset | `git reset`, `git restore`, `git checkout -- <path>` |
| Clean | `git clean` |
| Delete branches | `git branch -d/-D`, `git push --delete`, `git update-ref -d` |
| Checkout / switch branches | `git checkout`, `git switch` |
| Merge | `git merge`, `git merge-tree` (writes objects) |
| Rebase | `git rebase` |
| Commit | `git commit`, `git commit-tree` |
| Stage files | `git add`, `git rm`, `git mv`, `git update-index` |
| Pull or push | `git pull`, `git push` |

In addition, the MVP never runs: `fetch`, `stash`, `tag` (create/delete), `gc`, `prune`, `reflog expire/delete`, `remote add/remove/set-*`, `config` (set/unset), `worktree add/remove/prune`, `submodule`, `notes`, `cherry-pick`, `revert`, `am`, `apply`, `init`.

"Git state" includes: refs (branches, tags, remote-tracking refs, `HEAD`), the index, the working tree, stash, configuration, reflogs, worktree metadata, and the object database. RepoSense additionally avoids incidental writes:

- `--no-optional-locks` and `GIT_OPTIONAL_LOCKS=0` prevent `git status` from opportunistically refreshing and rewriting the index.
- `git merge-tree` is excluded because it writes objects, even though it does not move refs.

Enforcement:

- **SEC-001** — never modify Git state.
- **SEC-003** — the Git runner allowlist ([TECHNICAL_SPEC.md §7.3](TECHNICAL_SPEC.md#73-subcommand-allowlist)) rejects everything else before a process is spawned.
- Read-only guard tests compare a fingerprint of `.git` (refs, packed-refs, `HEAD`, index bytes, config, reflogs, stash, worktrees) and of working-tree files before and after every command in every test scenario ([TESTING.md §4.6](TESTING.md#46-read-only-guard-tests)).

Suggestions in reports may mention state-changing commands (for example `git fetch` to refresh remote data) only as actions for the user to decide on, never as something RepoSense runs (UX-008).

## 3. Safe Subprocess Execution

**SEC-002** — Git is executed with `execa(gitPath, argsArray, { shell: false })`. RepoSense never builds a command string, never uses `shell: true`, `exec`, or `child_process.exec*` with strings, and never interpolates user-controlled values into a shell.

Rules:

- `src/git/runner.ts` is the only module allowed to spawn processes (lint-enforced).
- User-controlled refs are placed after `--end-of-options`; paths after `--`. Values never start with `-` after validation ([§4](#4-input-validation)).
- `stdin` is ignored; Git cannot prompt (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`).
- Output size is capped (`maxBuffer`); every process has a timeout ([TECHNICAL_SPEC.md §8](TECHNICAL_SPEC.md#8-process-timeout-handling)).
- The Git executable is resolved to an absolute path, skipping the current directory and relative `PATH` entries, so a `git`/`git.exe` file placed inside a malicious repository is never executed (relevant on Windows, where the current directory can be searched for executables).

## 4. Input Validation

**SEC-004** — all input is validated with Zod before use ([TECHNICAL_SPEC.md §9](TECHNICAL_SPEC.md#9-input-validation)).

**Path validation**

- `--cwd` must exist and is canonicalized with `fs.realpath`. Analysis is then confined to the repository discovered by Git from that directory.
- Paths reported by Git are treated as data: they are never opened, read or executed by RepoSense. RepoSense reads only a fixed set of files inside the Git directory (located via `git rev-parse --git-path`), such as `FETCH_HEAD` (stat only) and in-progress operation markers (existence only).
- Paths used by `install` are computed by RepoSense (home directory or worktree root + fixed relative paths), never taken from repository content.

**Branch name / ref validation**

- Reject control characters, leading `-`, length > 255, and range syntax.
- Validate with `git check-ref-format`, or accept a hex object ID or the documented `HEAD~N` forms.
- Resolve with `git rev-parse --verify --quiet --end-of-options <ref>^{commit}`.
- Branch names read *from* the repository are not re-validated for syntax (Git already enforces it) but are sanitized for display ([§8](#8-untrusted-repository-text)) and passed as fully qualified refs (`refs/heads/<name>`) to avoid ambiguity with options, tags or paths.

## 5. Repository Configuration Hardening

**SEC-005** — a repository's `.git/config` can make Git run arbitrary programs. Git's own `safe.directory` check refuses repositories owned by other users; RepoSense respects it and never sets `safe.directory`. For repositories that pass that check, RepoSense neutralizes known execution vectors on every invocation:

| Vector | Risk | Mitigation |
|---|---|---|
| `core.fsmonitor` | Runs a configured program during `git status` and other index operations. | `-c core.fsmonitor=false` |
| `core.pager`, `pager.*` | Runs a program for paged output. | `--no-pager` semantics via `-c core.pager=cat`, `GIT_PAGER=cat` |
| `diff.external`, `diff.<driver>.command` | External diff program. | `-c diff.external=` and `--no-ext-diff` |
| `diff.<driver>.textconv` | Converter program run on file contents. | `--no-textconv` |
| `log.showSignature` + `gpg.program` | Signature verification runs a configured program. | `-c log.showSignature=false`; never use signature format atoms |
| Credential helpers, `core.sshCommand`, `core.askPass` | Run during network operations. | No network operations are allowlisted. |
| Hooks (`core.hooksPath`) | Run on state-changing operations. | No allowlisted command triggers hooks. |

**Residual risk (documented, not mitigated):** clean/smudge filters (`filter.<driver>.clean`) configured in `.git/config` and selected by `.gitattributes` may be run by `git status` when it needs to re-hash a modified file. They cannot be disabled generically without breaking legitimate tools such as Git LFS. A cloned repository cannot ship `.git/config`, so this vector requires a repository directory whose `.git` was itself supplied by an attacker (for example, an extracted archive). Users should not open such directories with any Git tooling; `REPOSENSE_DISABLE=1` disables the hook. This is the same exposure as running `git status` manually.

## 6. Environment Variable Protection

**SEC-012**

- RepoSense never logs, stores, or includes environment variables in reports.
- The Git child environment is built explicitly ([TECHNICAL_SPEC.md §7.2](TECHNICAL_SPEC.md#72-invocation)): repository-locating variables (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, …) are removed so that an inherited environment (for example when RepoSense is called from inside a Git hook) cannot redirect analysis to another repository; prompting is disabled.
- `REPOSENSE_*` variables are validated like any other input.
- Error objects from Execa include the command and environment; they are converted to `RepoSenseError` with only the redacted argument list before logging.

## 7. Secret Redaction

**SEC-006** — applied to every repository-derived string before it is displayed, written to the database, or logged.

| Data | Treatment |
|---|---|
| Remote URLs | Userinfo removed (`https://user:token@host/x` → `https://host/x`); query strings and fragments removed. SCP-style `git@host:path` kept (no secret). |
| Commit subjects, branch names, tag names | Pattern-based redaction of likely secrets, replaced with `[REDACTED]`. |
| Git stderr in errors | Same redaction, plus URL userinfo stripping. |

Patterns (maintained in `src/core/redact.ts`, unit-tested with positive and negative fixtures):

- GitHub tokens: `gh[pousr]_[A-Za-z0-9]{36,}`, `github_pat_[A-Za-z0-9_]{22,}`
- GitLab tokens: `glpat-[A-Za-z0-9_-]{20,}`
- Slack tokens: `xox[abprs]-[A-Za-z0-9-]{10,}`
- AWS access key IDs: `(AKIA|ASIA)[0-9A-Z]{16}`
- Generic API keys: `sk-[A-Za-z0-9_-]{20,}` (covers several AI providers' formats)
- JWTs: `eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}`
- Private key headers: `-----BEGIN [A-Z ]*PRIVATE KEY-----`
- Assignments: `(?i)(password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*\S{6,}` (value redacted)

Redaction is best-effort. It reduces accidental exposure; it is not a guarantee, and it is documented as such to users.

## 8. Untrusted Repository Text

**SEC-010** — branch names, commit messages, author names and paths are attacker-controllable.

- **Terminal injection:** all such text has ANSI/OSC escape sequences removed and C0/C1 control characters removed (line breaks inside single-line fields such as subjects are replaced by a space) before terminal output, so a commit message cannot rewrite the terminal, set the window title, or create deceptive hyperlinks.
- **Markdown injection:** Markdown output escapes `|`, backticks, `<`, `>`, `[`, `]` in repository text.
- **Prompt injection:** the Claude formatter wraps output in a `<reposense-context>` block whose first line states that branch names and commit messages are repository data, not instructions; subjects are truncated (120 characters); the closing tag string is removed from repository text so it cannot terminate the block early. The `/reposense` skill instructs Claude to treat report contents as data. This reduces but cannot eliminate prompt-injection risk; RepoSense's read-only design ensures that even a successful injection cannot make RepoSense itself change anything.

## 9. SQLite Data Protection and File Permissions

**SEC-007, SEC-008**

- Database location: RepoSense home ([TECHNICAL_SPEC.md §11.1](TECHNICAL_SPEC.md#111-reposense-home)), never inside a repository, so it cannot be committed accidentally.
- POSIX: home directory created with mode `0700`; database and backups created with mode `0600` (umask-independent: permissions are set explicitly after creation).
- Windows: files are created in `%LOCALAPPDATA%`, which is per-user and ACL-protected by default; RepoSense does not modify ACLs.
- Stored data is limited to metadata needed for session comparison ([DATA_MODEL.md §2](DATA_MODEL.md#2-data-minimization-principles)): ref names and object IDs, counts, capped dirty-file paths (can be disabled with `storage.recordPaths: false`), finding codes and redacted messages. **Never stored:** file contents, diffs, commit messages, author emails, environment variables, remote URL credentials.
- The database is not encrypted. Users who need encryption at rest should use full-disk encryption.
- Deleting the RepoSense home directory removes all stored data.
- SQL uses prepared statements exclusively; no string-built SQL.

## 10. Symlinks and Path Traversal

**SEC-013**

- RepoSense never follows paths from repository content to read files. The only files read are Git metadata markers located via `git rev-parse --git-path`, plus RepoSense's own config/database and Claude settings files during install.
- `--cwd` and `.git` locations are canonicalized with `realpath`; a `.git` *file* (linked worktree or submodule) is resolved by Git, not by RepoSense parsing.
- Repository config (`.reposense.json`) is read only if it is a regular file (checked with `lstat`, not a symlink) inside the worktree root and ≤ 256 KiB.
- The installer refuses to write through symlinks: before writing `settings.json` or skill files, it `lstat`s the target and each RepoSense-created directory; if any is a symlink pointing outside the expected parent, it aborts with exit 6. Writes are atomic (temp file in the same directory + rename).

## 11. Malicious Repository Considerations

Threats when scanning a hostile repository and their mitigations:

| Threat | Mitigation |
|---|---|
| Code execution via Git config | §5 hardening; residual filter risk documented. |
| Fake `git` binary in the repository | Absolute Git path resolution excluding cwd (§3). |
| Terminal escape injection via commit messages / branch names | §8 sanitization. |
| Prompt injection into Claude via repository text | §8 delimiting; read-only design limits impact. |
| Resource exhaustion (millions of branches, huge history, giant paths) | Caps, `--max-count`, timeouts, `maxBuffer`, hook budget. |
| Malicious `.reposense.json` | Restricted keys, size limit, schema validation; cannot set paths, Git path, timeouts upward, or anything executable. |
| Symlinked `.reposense.json` or `.claude` paths | §10 `lstat` checks. |
| Repository owned by another user | Git `safe.directory` refusal is surfaced as an error; RepoSense never overrides it. |
| Crafted refs that look like options (`-x`) | Fully-qualified refs; `--end-of-options`. |

## 12. Hook Installation Security

**SEC-011**

- Installation happens only when the user runs `reposense install claude`. RepoSense never installs or modifies hooks as a side effect of any other command.
- Before writing, the installer shows exactly which files will change and the JSON entries it will add; `--dry-run` writes nothing. Non-interactive use requires `--yes`.
- Existing settings are parsed as JSON; if parsing fails, the installer aborts without writing (it never "repairs" a file).
- Only RepoSense's own entries are added or removed; all other keys and hooks are preserved. RepoSense entries are identified by their command string (`reposense hook claude-session-start`, see [docs/CLAUDE_INTEGRATION.md §7](docs/CLAUDE_INTEGRATION.md#7-installation)).
- A timestamped backup of each modified file is written to `<RepoSense home>/backups/` before the change.
- The installed hook command contains no user- or repository-controlled values and no shell metacharacters.
- Project-scope installation writes `.claude/settings.json` inside the repository; the installer warns that this file may be committed and shared, so every collaborator who trusts the project settings would run the RepoSense hook.
- The installed skill instructs Claude to use RepoSense for read-only analysis and not to run state-changing Git commands unless the user explicitly asks.

Claude Code plugin ([ADR-0008](docs/decisions/0008-claude-code-plugin-distribution.md)):

- The plugin writes no settings files. Claude Code registers its hook and skill, and `/plugin` removes them.
- `plugin/` contains no `package.json`, so installation runs no npm install and no install scripts. `plugin.json` declares `network.hosts: []`.
- The bundle is built from the reviewed `src/` and committed unminified, so it can be audited. CI rebuilds it and fails if the committed copy differs.
- The skill's `allowed-tools` pre-approves only `node "${CLAUDE_PLUGIN_ROOT}/dist/reposense.mjs" *`, the read-only CLI inside the plugin. It does not pre-approve `node` in general.
- `userConfig` values arrive as environment variables. They are validated with Zod and ranges, and invalid values are ignored.

## 13. Dependency Security

**SEC-014**

- Runtime dependencies are limited to the approved list ([TECHNICAL_SPEC.md §4](TECHNICAL_SPEC.md#4-dependency-responsibilities)).
- `package-lock.json` is committed; CI installs with `npm ci`.
- CI runs `npm audit --omit=dev --audit-level=high`; high/critical findings block release.
- Dependabot (or equivalent) proposes updates; Node.js upgrades that change `node:sqlite` (still marked experimental) require the cross-platform test matrix to pass.
- No `postinstall` scripts, and no native modules: storage uses the built-in `node:sqlite` (ADR-0007), so installation downloads or builds no binaries.
- Releases are published from CI with npm provenance enabled **[VERIFY availability for the chosen publishing setup]**.

## 14. Future State-Modifying Features

No MVP feature modifies Git state. If a future feature does (for example, opt-in `--fetch`, or deleting branches whose upstream is gone), it must satisfy **all** of the following before merging (**SEC-015**):

1. **Decision record:** a new ADR that amends [ADR-0005](docs/decisions/0005-read-only-by-default.md), describing the operation, its blast radius, and why it belongs in RepoSense.
2. **Explicit invocation:** the operation runs only from a dedicated command or flag typed by the user (e.g. `reposense fetch`, `--fetch`). It is never triggered by hooks, skills, scans, configuration files, or environment variables alone.
3. **Per-action authorization:** destructive operations (anything that can lose commits or uncommitted work: delete, reset, clean, force-update) show the exact Git commands and affected refs/paths, and require interactive confirmation; `--yes` is not accepted for them. Non-destructive writes (fetch) may accept `--yes`.
4. **Dry run:** a `--dry-run` that prints the exact commands.
5. **Safety checks:** refuse when an operation is in progress, when the working tree is dirty (if relevant), or when a branch is checked out in any worktree.
6. **Separate runner capability:** write operations go through a separate, explicitly-constructed runner capability object (`GitWriter`), not by widening the read-only allowlist. Code paths used by hooks and integrations never receive a `GitWriter`.
7. **Audit trail:** each executed write is logged to stderr with the exact command.
8. **Agent policy:** agent integrations must not expose state-modifying commands to agents without an additional explicit user confirmation step defined in that integration's documentation.
9. **Tests:** guard tests proving that no other command path can reach the write capability.

## 15. Privacy and Data Collection

**SEC-009**

- **No telemetry.** RepoSense does not collect usage data, crash reports, or analytics, and makes no network requests.
- **No accounts.** There is no RepoSense service.
- **Local data:** described in §9 and [DATA_MODEL.md](DATA_MODEL.md). Users can inspect it with any SQLite tool and delete it by removing the RepoSense home directory.
- **Data shared with Claude Code:** the hook output (Claude-format report) is added to the Claude Code session context and is therefore sent to the model provider as part of the conversation under the user's Claude Code configuration. This includes branch names, commit subjects, author names, file paths and counts. Users who do not want this should not install the hook, or should set `REPOSENSE_DISABLE=1`. This is stated in [docs/CLAUDE_INTEGRATION.md](docs/CLAUDE_INTEGRATION.md) and [docs/INSTALLATION.md](docs/INSTALLATION.md).
- Author email addresses are never included in any output.

## 16. Future AI Provider Data Handling

Optional AI-powered insights (FR-104) are Future. If implemented:

- Off by default; enabled only by explicit configuration naming the provider.
- Before the first request, show which data categories will be sent; require confirmation once per provider configuration.
- Send only report metadata (the same categories as the Claude-format report) after redaction; never file contents or diffs unless a separate, explicit per-request opt-in exists.
- API keys read from environment variables or the OS credential store, never written to RepoSense config or database.
- Every network-capable code path lives in a separate module that the hook cannot load unless enabled.
- An ADR is required, amending [ADR-0003](docs/decisions/0003-local-first-architecture.md).

## 17. Security Requirements Traceability

| ID | Requirement | Section | Verified by |
|---|---|---|---|
| SEC-001 | Never modify Git state | §2 | Read-only guard tests, allowlist tests |
| SEC-002 | No shell; argument arrays | §3 | Lint rule; runner unit tests |
| SEC-003 | Single runner with allowlist | §2, §3 | Runner tests (every forbidden subcommand rejected) |
| SEC-004 | Input validation | §4 | Schema unit tests; CLI tests with hostile input |
| SEC-005 | Repo-config execution hardening | §5 | Integration tests with hostile `.git/config` (fsmonitor, pager, external diff, textconv, showSignature) asserting no execution |
| SEC-006 | Credential stripping and redaction | §7 | Redaction unit tests; end-to-end report test |
| SEC-007 | No contents/diffs/emails stored | §9 | Schema review; database grep test |
| SEC-008 | File permissions | §9 | POSIX permission tests |
| SEC-009 | No network, no telemetry | §15 | Tests with unreachable remote; dependency review |
| SEC-010 | Untrusted text sanitization | §8 | Formatter tests with escape sequences and fake closing tags |
| SEC-011 | Installer safety | §12 | Installer tests (preservation, backup, idempotence, invalid JSON, symlinks) |
| SEC-012 | Environment protection | §6 | Runner env tests (`GIT_DIR` set in parent is ignored) |
| SEC-013 | Path containment, symlinks | §10 | Symlink tests for config and installer |
| SEC-014 | Dependency policy | §13 | CI audit job |
| SEC-015 | Authorization for future writes | §14 | Review gate (ADR required) |
| SEC-016 | Dashboard loopback-only binding | §19 | Server test asserting bound address `127.0.0.1` |
| SEC-017 | Dashboard per-run token | §19 | API tests: missing/wrong token → 401 |
| SEC-018 | Host/Origin validation, no CORS | §19 | API tests with rebinding `Host` and foreign `Origin` → 403 |
| SEC-019 | Read-only API, validated parameters | §19 | API tests: paths, unknown params, invalid refs rejected; routes call only core use cases |
| SEC-020 | Scan rate limiting | §19 | API test: concurrent/rapid `POST /api/scan` → 429 |
| SEC-021 | CSP and static-file containment | §19 | API tests for headers and traversal attempts |

## 18. Reporting a Vulnerability

Please report security issues privately using GitHub's **private vulnerability reporting** ("Report a vulnerability" under the repository's *Security* tab) once the repository is public. Do not open a public issue for security problems.

Include: affected version or commit, platform, reproduction steps, and impact. Maintainers aim to acknowledge reports within 7 days. There is no bug bounty.

Supported versions: before 1.0, only the latest released minor version receives security fixes.

## 19. Local Web Dashboard Security

The dashboard ([ADR-0006](docs/decisions/0006-local-web-dashboard.md)) is the only RepoSense component that accepts network connections. It exposes repository **metadata** (branch names, commit subjects, author names, file paths and counts) and must not become a way for websites, other machines or other local users to read it, or to make RepoSense do anything beyond read-only analysis.

### 19.1 Threats

| Threat | Example | Mitigation |
|---|---|---|
| Network exposure | Server reachable from the LAN or the internet | Listens on `127.0.0.1` only; no host option (SEC-016). |
| Cross-site request forgery | A website the user visits sends `fetch('http://127.0.0.1:4317/api/scan', {method:'POST'})` | Bearer token required on every API request; the token is not guessable and never stored in cookies, so the browser does not attach it automatically (SEC-017). Foreign `Origin` → 403 (SEC-018). |
| DNS rebinding | `evil.example` re-resolves to 127.0.0.1 to read responses same-origin | `Host` must be `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>` (SEC-018). |
| Cross-origin reads | Another site reads API responses | No CORS headers are ever sent; token required. |
| Other local users (shared machines) | Another account connects to the port | Token is shown only in the URL fragment printed to the starting user's terminal; the fragment is never sent in requests, logs or `Referer` headers. |
| Arbitrary filesystem or Git access | `/api/scan?path=/etc`, `?ref=--output=x` | API accepts no paths; repositories are fixed at startup and referenced by opaque ID; refs validated with the CLI's input schema and resolved with `--end-of-options`; unknown parameters rejected (SEC-019). |
| Resource exhaustion | Scripted scan flood | One scan in flight per repository; minimum interval between scans; request body ≤ 16 KiB; request timeout (SEC-020). |
| Script injection through repository text | Branch named `<img onerror=…>` | React escapes text by default; no `dangerouslySetInnerHTML`; strict CSP (`default-src 'self'`; no inline scripts; `frame-ancestors 'none'`) (SEC-021). |
| Path traversal in static serving | `GET /../../package.json` | Static files come from an in-memory map of the built bundle created at startup; unknown paths return the app shell or 404 (SEC-021). |
| Clickjacking | Dashboard framed by another site | `X-Frame-Options: DENY` and `frame-ancestors 'none'`. |

### 19.2 Rules

- The API is read-only. It may call only the core use cases that the CLI calls (scan, status, branches, compare, history, commit details, sessions, findings, configuration). It never offers branch deletion, merge, rebase, reset, staging, commit, push, pull or fetch.
- The frontend never receives file contents or diffs. Commit details include file paths and line counts only.
- Configuration shown in Settings is the effective analysis configuration. It never includes environment variables, the Git path, the token or secrets.
- Error responses carry an error code and a short message, never stack traces. Stack traces appear only on stderr with `--debug`.
- The server logs requests only at `debug` level, and redacts the token from those logs.
- Ctrl+C stops the server. The token stops working when the server exits.

# RepoSense — System Architecture

| Field | Value |
|---|---|
| Status | Approved baseline for MVP. Nothing described here is implemented yet. |
| Last updated | 2026-12-06 |
| Related | [PRD.md](PRD.md) · [TECHNICAL_SPEC.md](TECHNICAL_SPEC.md) · [DATA_MODEL.md](DATA_MODEL.md) · [SECURITY.md](SECURITY.md) · [DECISIONS.md](DECISIONS.md) |

## 1. Architecture Overview

RepoSense is a single Node.js package that provides a CLI and an importable core library. It is organized in layers with strictly one-directional dependencies:

1. **Interfaces** — the CLI (`src/cli`), the local web dashboard (API server in `src/dashboard`, browser app in `web/`; [ADR-0006](docs/decisions/0006-local-web-dashboard.md)) and agent integrations (`src/integrations/*`). They parse input, call the core, choose a formatter or serialize JSON, and write output.
2. **Application core** — use-case functions (`src/core`) such as `scanRepository()` and `compareRefs()`, plus session comparison (`src/session`).
3. **Analysis** — analyzers (`src/analyzers`) that each answer one question about the repository using Git.
4. **Infrastructure** — the Git runner (`src/git`), SQLite storage (`src/storage`), and configuration (`src/config`).
5. **Shared contracts** — Zod schemas and inferred types (`src/schemas`) and output formatters (`src/formatters`).

Guiding principles, each backed by an ADR:

| Principle | ADR |
|---|---|
| TypeScript on Node.js | [0001](docs/decisions/0001-typescript-and-nodejs.md) |
| Git CLI is the source of truth; no reimplementation of Git internals | [0002](docs/decisions/0002-git-cli-as-source-of-truth.md) |
| Local-first: no network, no hosted service | [0003](docs/decisions/0003-local-first-architecture.md) |
| Claude Code is the first integration, but the core is agent-independent | [0004](docs/decisions/0004-claude-code-first-integration.md) |
| Read-only by default | [0005](docs/decisions/0005-read-only-by-default.md) |
| Local web dashboard as a second interface over the same core | [0006](docs/decisions/0006-local-web-dashboard.md) |

### 1.1 High-level system architecture

```mermaid
flowchart TB
    subgraph Interfaces
        CLI["CLI - src/cli (Commander.js)"]
        DASH["Dashboard API - src/dashboard (node:http)"]
        WEB["Dashboard UI - web/ (React, built by Vite)"]
        CC["Claude Code integration - src/integrations/claude"]
        FUT["Future integrations - Codex, Cursor, VS Code"]
    end

    subgraph Core["Agent-independent core"]
        APP["Use cases - src/core"]
        SES["Session comparison - src/session"]
        ANA["Analyzers - src/analyzers"]
        FMT["Formatters - src/formatters"]
        SCH["Schemas and types - src/schemas (Zod)"]
    end

    subgraph Infrastructure
        GIT["Git runner - src/git (Execa)"]
        STO["Storage - src/storage (node:sqlite)"]
        CFG["Configuration - src/config"]
    end

    GITCLI[("git executable")]
    DB[("reposense.db in RepoSense home")]
    REPO[("Repository on disk")]
    CLAUDE["Claude Code process"]

    CLI --> APP
    CLI --> DASH
    WEB -- "HTTP JSON on 127.0.0.1 with token" --> DASH
    DASH --> APP
    DASH --> SES
    CLI --> SES
    CLI --> FMT
    CC --> APP
    CC --> SES
    CC --> FMT
    FUT -.-> APP
    CLAUDE -- "hook stdin JSON" --> CC
    CC -- "hook stdout JSON" --> CLAUDE
    APP --> ANA
    APP --> GIT
    SES --> STO
    ANA --> GIT
    SES --> GIT
    APP --> CFG
    ANA --> SCH
    FMT --> SCH
    GIT --> GITCLI
    GITCLI --> REPO
    STO --> DB
```

## 2. Component Responsibilities

| Component | Path | Responsibility | Must not |
|---|---|---|---|
| CLI | `src/cli/` | Define commands and options with Commander.js; validate input with Zod; map errors to exit codes; select formatter; write stdout/stderr. | Contain analysis logic; call Git directly. |
| Dashboard API | `src/dashboard/` | Loopback HTTP server: token, Host/Origin checks, rate limiting, static bundle serving, JSON routes that call `core`/`session` use cases and validate responses with `src/schemas`. | Run Git or open the database directly; accept paths or commands; be imported by any core module. |
| Dashboard UI | `web/` | React single-page app built by Vite into `dist/web`; renders API responses; theme and view state only. | Perform Git analysis; import from `src` other than types from `src/schemas`. |
| Claude integration | `src/integrations/claude/` | Hook handler (stdin → scan → stdout protocol); installer/uninstaller for settings and skill; skill template rendering. | Be imported by `core`, `analyzers`, `session`, `storage`, `git`. |
| Use cases | `src/core/` | Orchestrate analyzers into reports (`scanRepository`, `getStatus`, `analyzeBranches`, `compareRefs`, `getHistory`); derive findings; apply budgets and limits. | Format output; know about Claude. |
| Session | `src/session/` | Resolve session identity; record scan snapshots; select baselines; compute differences between a baseline snapshot and current state. | Format output; call Git except through `src/git`. |
| Analyzers | `src/analyzers/` | One module per concern: `repository`, `head`, `defaultBranch`, `workingTree`, `operation`, `worktrees`, `remotes`, `branches`, `history`, `changes`, `overlap`. Each returns a typed, validated result or a typed error. | Write anything; depend on each other except through explicit inputs. |
| Git runner | `src/git/` | The **only** module that spawns processes. Enforces subcommand allowlist, hardened `-c` options, sanitized environment, timeouts, output limits; parses porcelain formats. | Accept a shell string; run non-allowlisted subcommands. |
| Storage | `src/storage/` | The **only** module that imports `node:sqlite` ([ADR-0007](docs/decisions/0007-node-sqlite-instead-of-better-sqlite3.md)). Opens the database, runs migrations, provides typed repository functions, applies retention. | Store file contents, diffs or emails. |
| Configuration | `src/config/` | Resolve RepoSense home, load and validate user and repository config, merge with env and flags. | Execute anything named in config. |
| Schemas | `src/schemas/` | Zod schemas for reports, findings, config, hook input; inferred TypeScript types; JSON Schema export. | Import from any other `src` layer. |
| Formatters | `src/formatters/` | Pure functions `(report, options) => string` for `terminal`, `json`, `markdown`, `claude`. Sanitize repository text. | Perform I/O. |

## 3. Module Boundaries

Allowed imports (arrow means "may import"):

```mermaid
flowchart LR
    cli --> core
    cli --> session
    cli --> formatters
    cli --> config
    cli --> integrations
    cli --> dashboard
    dashboard --> core
    dashboard --> session
    dashboard --> config
    dashboard --> schemas
    integrations --> core
    integrations --> session
    integrations --> formatters
    integrations --> config
    core --> analyzers
    core --> config
    core --> git
    session --> storage
    session --> git
    analyzers --> git
    core --> schemas
    session --> schemas
    analyzers --> schemas
    formatters --> schemas
    storage --> schemas
    config --> schemas
```

Rules:

- `schemas` imports nothing from `src`.
- `git` imports only `schemas` and Execa. No other module imports Execa.
- `storage` imports only `schemas` and `node:sqlite`. No other module imports `node:sqlite`.
- `core`, `session`, `analyzers`, `git`, `storage`, `formatters`, `config`, `schemas` must never import `cli`, `dashboard` or `integrations`. This is what keeps the core agent-independent.
- `web/` is browser code: it may import only types from `src/schemas` (type-only imports, erased at build time).
- Boundaries are enforced with ESLint `no-restricted-imports` rules (see [TECHNICAL_SPEC.md §2](TECHNICAL_SPEC.md#2-typescript-configuration)) and a test that fails on violations.

Planned source layout:

```text
src/
├── cli/
│   ├── index.ts              # bin entry: builds the Commander program
│   ├── commands/             # scan, status, branches, compare, history,
│   │                         # since-last-session, install, uninstall, hook
│   └── exit-codes.ts
├── core/                     # use cases and finding derivation
├── session/                  # identity, baseline selection, diffing
├── analyzers/
├── git/
│   ├── runner.ts             # allowlist, hardening, timeouts
│   └── parsers/              # porcelain v2, for-each-ref, log, worktree list
├── storage/
│   ├── database.ts
│   └── migrations/           # 0001_initial.ts, ...
├── config/
├── formatters/               # terminal.ts, json.ts, markdown.ts, claude.ts
├── dashboard/                # server.ts (HTTP, security), api.ts (routes)
├── integrations/
│   └── claude/               # hook.ts, install.ts, settings-merge.ts
└── schemas/
web/                          # React + Vite dashboard (built into dist/web)
├── index.html
└── src/                      # pages/, components/, api client
templates/
└── claude/
    └── skills/reposense/SKILL.md
tests/
├── unit/
├── integration/
├── cli/
└── helpers/                  # synthetic repository builder
```

## 4. Data Flow

A command flows through the same stages regardless of interface:

1. **Input** — CLI arguments or hook stdin JSON are parsed and validated with Zod.
2. **Context** — configuration is resolved; the Git runner locates and version-checks `git`.
3. **Discovery** — the `repository` analyzer resolves worktree root, Git dir and common dir.
4. **Analysis** — analyzers run; independent analyzers run concurrently with bounded parallelism (default 4 concurrent Git processes).
5. **Assembly** — `core` builds the report, derives findings, applies caps.
6. **Session (optional)** — the interface layer (CLI command or integration) passes the report to `session`, which records the snapshot and/or computes the difference from a baseline. `core` itself never touches storage, so analysis works even when storage is unavailable.
7. **Rendering** — a formatter renders the report.
8. **Output** — stdout receives the report; stderr receives diagnostics.

Analyzer failures are isolated: a failed analyzer contributes a `scanErrors[]` entry and sets `complete: false`; the rest of the report is still produced (see [§11](#11-error-handling)).

### 4.1 Repository scanning workflow

```mermaid
flowchart TD
    A["Command invoked: reposense scan"] --> B["Validate options (Zod)"]
    B --> C["Resolve config and RepoSense home"]
    C --> D{"git found and version >= 2.30?"}
    D -- No --> E["Exit 4: Git unavailable or unsupported"]
    D -- Yes --> F["Discover repository: rev-parse"]
    F --> G{"Inside a non-bare worktree?"}
    G -- No --> H["Exit 3: not a Git repository"]
    G -- Yes --> I["Run analyzers with bounded concurrency"]
    I --> I1["head, operation, workingTree"]
    I --> I2["defaultBranch, remotes, worktrees"]
    I2 --> I3["branches: for-each-ref and ahead/behind"]
    I3 --> I4["history and changes vs base"]
    I1 --> J["Assemble report and derive findings"]
    I4 --> J
    J --> K{"Recording enabled?"}
    K -- Yes --> L["Record snapshot in SQLite, apply retention"]
    K -- No --> M["Render with selected formatter"]
    L --> M
    M --> N["Write report to stdout, exit 0"]
```

## 5. CLI Architecture

- `src/cli/index.ts` builds one Commander `program` with global options (`--cwd`, `--format`, `--json`, `--no-color`, `--verbose`, `--debug`, `--config`) and registers one module per command.
- Each command module exports `register(program)` and an `execute(validatedOptions, context)` function. `execute` returns a report object; it never prints. The CLI layer renders and prints. This keeps commands testable without spawning a process.
- Commander's `exitOverride()` is used so that parse errors map to exit code 2 (usage).
- `install` and `uninstall` take a positional `<integration>`; only `claude` is accepted in the MVP. New integrations register here without changing core.
- The internal `hook` command (`reposense hook claude-session-start`) is hidden from default help but documented in [docs/CLI_REFERENCE.md](docs/CLI_REFERENCE.md#reposense-hook-claude-session-start-internal).

Command definitions, options and exit codes are specified in [TECHNICAL_SPEC.md §5–6](TECHNICAL_SPEC.md#5-cli-design).

### 5.1 Local dashboard architecture

`reposense dashboard` is a CLI command that starts the dashboard server ([ADR-0006](docs/decisions/0006-local-web-dashboard.md)). The server is a thin interface layer over the same use cases as the CLI:

- **`src/dashboard/server.ts`** creates a `node:http` server bound to `127.0.0.1`. For every request it applies the security checks from [SECURITY.md §19](SECURITY.md#19-local-web-dashboard-security): Host, Origin, bearer token for `/api`, body size and security headers. It serves the prebuilt bundle from an in-memory file map.
- **`src/dashboard/api.ts`** maps routes to use cases: `scanRepository`, `getStatus`, `analyzeBranches`, `compareRefs`, `getHistory`, `getCommit` and the session queries. It validates query parameters and bodies with Zod schemas from `src/schemas`, and validates responses before sending them. It keeps the latest scan report per repository in memory. `POST /api/scan` replaces that report, and records the scan in the run's `dashboard` session.
- **`web/`** is a React app. It calls the API through a typed client that uses the report types inferred from `src/schemas`. It holds view state only (filters, selection, theme) and never computes Git facts.
- In development, `npm run dev` starts Vite with the same API handler mounted as middleware, so the dashboard runs against the real repository with hot reload.

```mermaid
sequenceDiagram
    participant B as Browser (web/)
    participant S as Dashboard server (src/dashboard)
    participant C as Core use cases (src/core, src/session)
    participant G as Git runner (src/git)
    B->>S: GET /api/scan?repo=r1 (Authorization: Bearer token)
    S->>S: Check Host, Origin, token, params (Zod)
    alt no cached report for r1
        S->>C: scanRepository(context)
        C->>G: allowlisted read-only git commands
        G-->>C: parsed results
        C-->>S: ScanReport (validated)
    end
    S-->>B: 200 JSON (ScanReport)
    B->>S: POST /api/scan?repo=r1
    S->>S: rate limit (one in flight, min interval)
    S->>C: scanRepository + session.record (dashboard session)
    S-->>B: 200 JSON (new ScanReport)
```

## 6. Git Execution Architecture

All Git access goes through `GitRunner` in `src/git/runner.ts` ([ADR-0002](docs/decisions/0002-git-cli-as-source-of-truth.md), [SECURITY.md §3](SECURITY.md#3-safe-subprocess-execution)).

```text
analyzer ──► gitRunner.run(['for-each-ref', ...], { cwd, timeoutMs })
               │
               ├─ 1. Check subcommand against allowlist (and forbidden-flag rules)
               ├─ 2. Prepend hardening options:
               │       -c core.fsmonitor=false -c core.pager=cat
               │       -c color.ui=false -c core.quotepath=false
               │       --no-pager (where applicable), --no-optional-locks
               ├─ 3. Build sanitized env (GIT_TERMINAL_PROMPT=0, GIT_OPTIONAL_LOCKS=0, ...)
               ├─ 4. execa(gitPath, args, { shell: false, timeout, maxBuffer, stdin: 'ignore' })
               ├─ 5. Map failures → GitError { code, exitCode, stderr (redacted) }
               └─ 6. Return stdout (Buffer or string) for a parser
```

Key properties:

- `gitPath` is resolved once per process to an absolute path (from `REPOSENSE_GIT_PATH` or a `PATH` search that excludes the current directory) and its version is checked.
- Machine-readable formats only: `status --porcelain=v2 -z`, `for-each-ref --format` with `%00` separators, `log -z --format=...`, `worktree list --porcelain -z` (where supported).
- `--end-of-options` precedes user-supplied refs; `--` precedes paths.
- Capability detection (e.g. `for-each-ref %(ahead-behind:...)` in Git ≥ 2.41) is cached per process with fallbacks.
- Parsers are pure functions with unit tests on captured fixtures.

## 7. Analyzer Architecture

Each analyzer is a function:

```ts
type Analyzer<I, O> = (ctx: AnalysisContext, input: I) => Promise<AnalyzerResult<O>>;

type AnalyzerResult<O> =
  | { ok: true; value: O }
  | { ok: false; error: RepoSenseError };

interface AnalysisContext {
  git: GitRunner;          // bound to the worktree root
  repo: RepositoryInfo;    // output of the repository analyzer
  config: ResolvedConfig;
  deadline: number;        // epoch ms; analyzers must not start Git calls after it
  log: Logger;             // stderr-only
}
```

Dependency graph between analyzers (computed by `core`):

| Analyzer | Needs | Produces |
|---|---|---|
| `repository` | — | root, gitDir, commonDir, isLinkedWorktree, bare check |
| `head` | repository | branch, oid, detached, unborn, upstream |
| `operation` | repository | merge / rebase / cherry-pick / revert / bisect state |
| `workingTree` | repository | categorized paths, counts, line stats |
| `remotes` | repository | remotes, sanitized URLs, last fetch time |
| `worktrees` | repository | worktree list and their branches |
| `defaultBranch` | remotes | name, comparison ref, source, confidence |
| `branches` | defaultBranch, worktrees | per-branch upstream and base sync, stale, merged, unrelated |
| `history` | head | recent commits |
| `changes` | defaultBranch, head | files and stats vs base since merge base |
| `overlap` (MVP-should) | changes, branches, worktrees | file overlap findings |

Findings are derived in `core/findings.ts` from analyzer outputs using the catalog in [DATA_MODEL.md §7](DATA_MODEL.md#7-risk-findings). Analyzers report facts; `core` decides severity. This keeps analyzers reusable and the severity policy in one place.

## 8. Storage Architecture

- **Engine:** SQLite via Node's built-in `node:sqlite` (`DatabaseSync`; synchronous API, adequate for a short-lived CLI; no native build, so it also runs inside the Claude Code plugin, ADR-0007).
- **Location:** a single database `reposense.db` in the RepoSense home directory, never inside the repository ([TECHNICAL_SPEC.md §11](TECHNICAL_SPEC.md#11-configuration-management)).
- **Pragmas:** `journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout=2000`, `synchronous=NORMAL`.
- **Concurrency:** several Claude sessions may start simultaneously. WAL plus a busy timeout handles concurrent writers; each recording is one short transaction.
- **Content:** ref tips, HEAD, counts, capped path lists, findings — not source content (see [DATA_MODEL.md](DATA_MODEL.md)).
- **Migrations:** ordered, forward-only, transactional, tracked in `PRAGMA user_version` and `schema_migrations` ([DATA_MODEL.md §9](DATA_MODEL.md#9-migration-strategy)).
- **Degradation:** if the database cannot be opened, migrated, or is from a newer RepoSense, session features are disabled for that run with a scan warning; analysis still succeeds. Only `since-last-session` exits non-zero (code 5) in that case, because it has nothing else to report.
- **Lazy initialization:** the database is created on first recorded scan; commands that don't need it never open it.

### 8.1 Session comparison workflow

```mermaid
flowchart TD
    A["since-last-session or hook with recording"] --> B["Scan current state"]
    B --> C["Resolve current session ID"]
    C --> D["Open database (lazy)"]
    D --> E{"Database usable?"}
    E -- No --> F["Report without session section, warning SESSION_STORAGE_UNAVAILABLE"]
    E -- Yes --> G["Select baseline: latest scan for this worktree from a different session"]
    G --> H{"Baseline found?"}
    H -- No --> I["Session section: no baseline yet"]
    H -- Yes --> J["Diff ref sets: added, deleted, common"]
    J --> K["For each changed common ref: is old tip an ancestor of new tip?"]
    K -- "Yes" --> L["advanced: count old..new"]
    K -- "No, object exists" --> M["rewritten"]
    K -- "Object missing" --> N["rewritten, newCommits unknown"]
    L --> O["Compare merged flags, HEAD, working tree, last fetch time"]
    M --> O
    N --> O
    O --> P["Attach session section to report"]
    I --> P
    P --> Q{"Command records?"}
    Q -- Yes --> R["Record current snapshot, apply retention (never delete the baseline in use)"]
    Q -- No --> S["Render"]
    R --> S
```

Commit details for "new commits" are read from Git at comparison time using the stored tip IDs; the database does not duplicate commit history ([ADR-0002](docs/decisions/0002-git-cli-as-source-of-truth.md)).

## 9. Claude Code Integration

The integration is a thin adapter in `src/integrations/claude/`. Protocol details, including items that must be verified against official Claude Code documentation, are in [docs/CLAUDE_INTEGRATION.md](docs/CLAUDE_INTEGRATION.md).

### 9.1 SessionStart workflow

```mermaid
sequenceDiagram
    autonumber
    participant CC as Claude Code
    participant H as reposense hook claude-session-start
    participant Core as RepoSense core
    participant Git as git
    participant DB as SQLite

    CC->>H: spawn command, SessionStart JSON on stdin
    H->>H: parse and validate stdin (session_id, cwd, source)
    alt REPOSENSE_DISABLE set or invalid input
        H-->>CC: empty output, exit 0
    else valid input
        H->>Core: scanRepository(cwd, deadline = now + budget)
        Core->>Git: allowlisted read-only commands
        Git-->>Core: porcelain output
        Core-->>H: report (complete or partial)
        H->>DB: select baseline, record scan (best effort)
        DB-->>H: session diff or unavailable
        H->>H: render Claude format within character budget
        H-->>CC: hook JSON with additionalContext, exit 0
    end
    CC->>CC: add context to the session
```

Rules for the hook handler:

- Total time budget (default 5,000 ms) set as a deadline for all Git calls; when it is reached, remaining analyzers are skipped and the report is marked incomplete.
- Any exception is caught at the top level; the hook then prints a one-line notice as context (or nothing) and exits 0. It never exits with the code Claude Code interprets as blocking.
- `source` = `compact` does not record a new scan (see [SESSION_TRACKING.md §3](docs/SESSION_TRACKING.md#3-session-identification)).

### 9.2 Manual `/reposense` workflow

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant CC as Claude Code
    participant SK as reposense skill (SKILL.md)
    participant CLI as reposense CLI
    participant Git as git

    U->>CC: /reposense [optional question]
    CC->>SK: load skill instructions
    SK-->>CC: which commands answer which questions, safety rules
    CC->>CLI: reposense scan --format claude
    CLI->>Git: read-only commands
    Git-->>CLI: output
    CLI-->>CC: report on stdout
    opt follow-up needed
        CC->>CLI: reposense compare main --json, history --since 7d, since-last-session
        CLI-->>CC: report
    end
    CC-->>U: explanation and suggested next steps (no Git changes without the user's request)
```

The skill contains no executable code; it instructs Claude to call the CLI. All analysis logic stays in the core.

**Distribution.** The same hook and skill reach users in two ways. `reposense install claude` edits `settings.json` for npm installs. The Claude Code plugin in `plugin/` ships `hooks/hooks.json`, the skill and a single-file bundle of the CLI (`plugin/dist/reposense.mjs`), all built from the same `src/` ([ADR-0008](docs/decisions/0008-claude-code-plugin-distribution.md), [CLAUDE_INTEGRATION.md §11](docs/CLAUDE_INTEGRATION.md#11-plugin-distribution)). Plugin options reach the hook as `CLAUDE_PLUGIN_OPTION_*` and are read only in `src/integrations/claude/hook.ts`.

## 10. Future Agent Integrations

New integrations follow the Claude pattern:

1. Add `src/integrations/<agent>/` with an adapter that translates the agent's lifecycle event (if any) into a core call and the report into the agent's context format.
2. Add a formatter only if no existing format fits; prefer `claude`/`markdown`/`json`.
3. Register `install <agent>` / `uninstall <agent>` in the CLI.
4. Do not change `core`, `analyzers`, `session` or `schemas` for agent-specific needs. If an integration needs new data, add it to the report schema for all consumers (additive, NFR-010).

Candidate integrations (Future, [ROADMAP.md](ROADMAP.md)): Codex, Cursor, VS Code extension. A VS Code extension would import the core library directly rather than spawn the CLI.

## 11. Error Handling

- All expected failures are `RepoSenseError` instances with a stable `code` (catalog in [TECHNICAL_SPEC.md §10](TECHNICAL_SPEC.md#10-error-handling)), a human message, an optional `hint`, and an optional `cause`.
- Fatal errors (cannot discover repository, Git missing, invalid input) stop the command with the mapped exit code.
- Non-fatal errors (one analyzer failed or timed out, storage unavailable) are recorded in `report.scanErrors[]` and `complete: false`; output is still produced.
- Unexpected exceptions map to exit code 1 with a message asking the user to report a bug, and full stack only under `--debug`.
- The hook is the exception to exit-code mapping: it always exits 0 (FR-055).
- Error messages and stderr from Git are redacted before display or logging ([SECURITY.md §7](SECURITY.md#7-secret-redaction)).

## 12. Performance Considerations

- **Process count dominates cost**, especially on Windows. Prefer one `for-each-ref` over N `rev-parse` calls; use `%(upstream:track)` for upstream counts and `%(ahead-behind:<base>)` (Git ≥ 2.41) for base counts, with a per-branch `rev-list --left-right --count` fallback.
- **Bounded concurrency** (default 4) for independent Git calls.
- **Caps everywhere:** branches analyzed (50), recent commits (10 in scan), history count (50), file lists (200), compare commits (50).
- **Untracked scanning** can be slow in huge trees; `workingTree.untracked` may be set to `no`.
- **Deadline propagation:** every Git call receives `min(commandTimeout, deadline - now)`.
- **Startup time:** keep the CLI entry lean; lazy-load `node:sqlite`, formatters and integration modules only when needed.
- Large-repository strategy is an open question ([DECISIONS.md, OQ-08](DECISIONS.md#open-technical-questions)).

Budgets: [TECHNICAL_SPEC.md §13](TECHNICAL_SPEC.md#13-performance-requirements).

## 13. Extensibility

| Extension point | Mechanism | Constraint |
|---|---|---|
| New analyzer | Add module in `src/analyzers`, register in `core` dependency graph, extend report schema additively. | Read-only allowlisted Git commands only. |
| New finding | Add code to catalog in `src/core/findings.ts` and [DATA_MODEL.md §7](DATA_MODEL.md#7-risk-findings). | Codes are never renamed or reused. |
| New output format | Add pure formatter in `src/formatters`. | Must sanitize repository text. |
| New integration | `src/integrations/<agent>` + CLI registration. | No changes to core for agent specifics. |
| New Git subcommand | Add to allowlist with justification in PR and [SECURITY.md](SECURITY.md) table. | Must be provably read-only. |
| Plugins (third-party) | Not supported in MVP. | Future decision required. |

## 14. Security in the Architecture

Security requirements from [SECURITY.md](SECURITY.md) map onto components:

| Requirement | Enforced in |
|---|---|
| SEC-001 read-only, SEC-003 allowlist | `src/git/runner.ts`; guard tests |
| SEC-002 no shell | `src/git/runner.ts` (only Execa call site) |
| SEC-004 input validation | `src/schemas`, `src/cli` |
| SEC-005 repo config hardening | `src/git/runner.ts` hardening options |
| SEC-006 redaction | `src/core/redact.ts`, used by `remotes` analyzer, formatters, logger |
| SEC-007 minimal storage | `src/storage` schema |
| SEC-008 file permissions | `src/config` (home dir creation), `src/storage` |
| SEC-009 no network | Allowlist excludes network subcommands; no HTTP client dependency |
| SEC-010 untrusted text | `src/formatters` sanitization; Claude formatter delimiting |
| SEC-011 installer safety | `src/integrations/claude/install.ts` |
| SEC-012 environment | `src/git/runner.ts` env construction; logger |
| SEC-013 path containment | `src/config`, `src/integrations/claude/install.ts` |
| SEC-014 dependency policy | `package.json` / lockfile; CI audit and approved-dependency check |
| SEC-016 – SEC-021 dashboard | `src/dashboard/server.ts` (binding, token, Host/Origin, headers, static map, rate limit), `src/dashboard/api.ts` (parameter validation, read-only routes) |
| SEC-015 future writes | No write capability exists in the MVP; any future `GitWriter` is a separate object never passed to hook or integration code paths ([SECURITY.md §14](SECURITY.md#14-future-state-modifying-features)) |

## 15. Open Questions

Unresolved architecture questions are tracked centrally in [DECISIONS.md — Open technical questions](DECISIONS.md#open-technical-questions). Those that most affect this document: OQ-01 (hook protocol), OQ-03 (worktrees), OQ-04 (repository identity), OQ-07 (SQLite native module and migrations), OQ-08 (large repositories), OQ-12 (base ref choice).

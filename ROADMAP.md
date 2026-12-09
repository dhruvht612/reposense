# RepoSense — Development Roadmap

| Field | Value |
|---|---|
| Current phase | **Phases 1–4 implemented, with gaps** (see [Status snapshot](#status-snapshot)). Phase 5 (release) in progress. |
| Target first release | v0.1.0 at the end of Phase 5 |
| Last updated | 2026-12-07 |
| Related | [PRD.md](PRD.md) · [ARCHITECTURE.md](ARCHITECTURE.md) · [TESTING.md](TESTING.md) · [CHANGELOG.md](CHANGELOG.md) |

Phases are ordered by dependency. A phase may start when its dependencies' completion criteria are met; work within a phase can be parallelized. No dates are committed; phases are scoped, not scheduled.

```mermaid
flowchart LR
    P0["Phase 0: Documentation and architecture"] --> P1["Phase 1: Git intelligence core"]
    P1 --> P2["Phase 2: CLI and output formats"]
    P1 --> P3["Phase 3: Session awareness"]
    P2 --> P3
    P2 --> P4["Phase 4: Claude Code integration"]
    P3 --> P4
    P4 --> P5["Phase 5: Quality and release v0.1.0"]
    P5 --> F["Future phases"]
```

## Status snapshot

As of 2026-12-07, `main` @ `83c7987` (PRs #1–#3). There are 132 tests, and CI is green on Ubuntu, Windows and macOS.

| Phase | Status | Done | Remaining |
|---|---|---|---|
| 0 — Documentation | ✅ Complete | All Phase 0 documents; ADR-0006 (dashboard) added later | — |
| 1 — Git core | 🟡 Mostly done | Runner with allowlist, hardening and timeouts; parsers; repository, working-tree, branch and history analyzers; default-branch detection; findings; config; synthetic-repo builder and read-only fingerprint guard | File-overlap analyzer (FR-025, AC-016). Scenarios S-18–S-23 beyond what the AC tests already cover. OQ-02, OQ-03, OQ-05 and OQ-12 are not reviewed. (Analyzer AC tests AC-001–AC-015 and the 85 % coverage gate are done.) |
| 2 — CLI and formats | 🟡 Mostly done | `scan`, `status`, `branches`, `compare` and `history`; terminal, JSON, Markdown and Claude formats; exit codes; stderr logger | Published JSON Schema (FR-041). Terminal color (FR-040). A real Markdown linter for AC-023 (a structural check runs now). (CLI, formatter and contract tests AC-021–AC-025, AC-031, AC-036, AC-038, AC-041–AC-044 are done.) |
| 3 — Sessions | ✅ Done | SQLite storage (`node:sqlite`) and migrations; session identity (CLI, env, Claude); baseline selection; scan recording (`--no-record`); `since-last-session` (`--session`, `--scan`, `--record`); ancestry classification (advanced, rewritten, deleted-merged, missing commits), newly merged and default-branch progress (FR-032–FR-034); retention (FR-035); S-17 (AC-018), AC-019 unreachable-baseline and AC-020 tests | — (`HISTORY_REWRITTEN` finding and AC-017–AC-020 tests are done.) |
| 4 — Claude Code | 🟡 Mostly done | `hook claude-session-start` (budget, sources, recording, `CLAUDE_ENV_FILE`); `/reposense` skill; `install claude` / `uninstall claude`; Claude Code plugin with marketplace and userConfig (ADR-0008, verified with `claude -p --plugin-dir` on Windows); AC-026, AC-028, AC-029, AC-030 tests. Verified in real Claude Code on Windows (V-01, V-02, V-03, V-05, V-07, V-10, V-12, V-13, V-14) | Real-installation checks on macOS and Linux (the slow-Git AC-027 test runs there in CI). `resume`, `compact` and user scope. The official-docs check and resolving the [VERIFY] markers. |
| Dashboard (ADR-0006) | 🟡 MVP shipped | `reposense dashboard`: loopback server, token auth, read-only APIs, React UI | A real-browser 375 px layout check (the AC-056 component test checks markup only). (API and component tests AC-045–AC-056 are done.) |
| 5 — Release | 🟡 In progress | Benchmarks, CI install smoke test, `npm audit`, version 0.1.0, docs pass, CHANGELOG | Tag and GitHub release. After it: macOS/Linux Claude Code check; FR-040, FR-041 next release |

---

## Phase 0 — Documentation and Architecture

**Status: Complete.**

| Deliverables | Requirements |
|---|---|
| PRD, architecture, technical specification, data model, security model, testing strategy, roadmap, agent instructions, contributing guide, changelog, ADRs 0001–0005, user and integration docs | — |

**Dependencies:** none.

**Completion criteria:**

- [x] All documents listed in [README.md](README.md#documentation) exist with substantive content.
- [x] Internal links resolve; Mermaid diagrams render.
- [x] Every MVP requirement has acceptance criteria.
- [x] Open technical questions recorded with recommendations ([DECISIONS.md](DECISIONS.md#open-technical-questions)).

---

## Phase 1 — Git Intelligence Core

**Status: Mostly done.** See the [status snapshot](#status-snapshot) for what remains.

**Goal:** a tested library that produces a correct report object for any repository in the scenario set.

| Deliverable | Requirements |
|---|---|
| Project scaffolding: `package.json`, `tsconfig.json`, ESLint (with boundary rules), Prettier, Vitest, CI skeleton (lint, typecheck, unit tests on 3 OSes) | NFR-003, NFR-004, NFR-012 |
| Zod schemas for report, findings, config, input (`src/schemas`) | FR-041, NFR-010 |
| Git runner: path resolution, version/capability detection, allowlist, hardening, env sanitization, timeouts, deadline | SEC-001–SEC-005, SEC-012, NFR-005 |
| Parsers: porcelain v2, `for-each-ref`, `log -z`, `worktree list` | — |
| Analyzers: repository discovery, HEAD, operation state, working tree, worktrees, remotes + freshness | FR-001, FR-002, FR-004–FR-007 |
| Default branch detection and base ref selection | FR-003 |
| Branch analysis: upstream/base sync, states, stale, no-upstream/gone, merged, unrelated, checked-out-elsewhere, caps | FR-010–FR-014, FR-016–FR-019 |
| History and change analysis; ref comparison | FR-015, FR-020–FR-024 |
| Findings derivation; redaction and sanitization utilities | FR-044, SEC-006, SEC-010 |
| Config loading and precedence | FR-060 |
| Synthetic repository builder, fingerprint helper, scenarios S-01–S-23 | [TESTING.md §5](TESTING.md#5-synthetic-repository-scenarios) |
| File overlap analyzer | FR-025 (MVP-should) |

**Dependencies:** Phase 0.

**Completion criteria:**

- Analyzer integration tests pass for all scenarios on Windows, macOS and Linux.
- Read-only guard and runner allowlist tests pass; security tests in [TESTING.md §4.7](TESTING.md#47-security-tests) pass.
- Coverage ≥ 85 % for `src/git`, `src/analyzers`, `src/core`.
- Open questions OQ-02, OQ-03, OQ-05, OQ-12 reviewed with implementation evidence and updated in [DECISIONS.md](DECISIONS.md).

---

## Phase 2 — CLI and Output Formats

**Status: Mostly done.** See the [status snapshot](#status-snapshot) for what remains.

**Goal:** all analysis commands usable from the terminal in four formats.

| Deliverable | Requirements |
|---|---|
| Commander program, global options, exit-code mapping, error rendering | [TECHNICAL_SPEC.md §5](TECHNICAL_SPEC.md#5-cli-design), UX-005 |
| Commands: `scan`, `status`, `branches`, `compare`, `history` | FR-015, FR-020–FR-023 |
| Terminal formatter (color, width, sanitization) | FR-040, UX-001, UX-004 |
| JSON formatter + published JSON Schema | FR-041, NFR-010 |
| Markdown formatter | FR-042 |
| Claude formatter with budget and delimiting | FR-043, UX-006, SEC-010 |
| Logger (stderr only, levels) | NFR-011 |
| CLI tests, formatter snapshots, schema contract test | [TESTING.md §4.3](TESTING.md#43-cli-testing) |

**Dependencies:** Phase 1.

**Completion criteria:**

- Every command and option in [docs/CLI_REFERENCE.md](docs/CLI_REFERENCE.md) except session and integration commands behaves as documented; CLI tests pass on all OSes.
- AC-021 through AC-025 pass.
- `scan` meets the small/medium performance budgets on Linux.

---

## Phase 3 — Session Awareness

**Status: Done** (2026-12-08).

**Goal:** RepoSense remembers previous scans and explains what changed.

| Deliverable | Requirements |
|---|---|
| RepoSense home resolution and permissions | SEC-008, [TECHNICAL_SPEC.md §11.1](TECHNICAL_SPEC.md#111-reposense-home) |
| SQLite storage: lazy open, pragmas, migration runner, `0001_initial`, backups | FR-030, [DATA_MODEL.md §5, §9](DATA_MODEL.md#5-scans-sessions-and-sqlite-schema) |
| Session identity (CLI, env) and baseline selection | FR-031, [docs/SESSION_TRACKING.md](docs/SESSION_TRACKING.md) |
| Recording in `scan` (`--no-record`) | FR-030 |
| Session diff and `since-last-session` command | FR-032–FR-034 |
| Retention | FR-035 |
| Graceful degradation when `node:sqlite` or the database fails | FR-034, OQ-07 |

**Dependencies:** Phase 1 (snapshots come from reports), Phase 2 (command surface).

**Completion criteria:**

- Session tests in [TESTING.md §4.5](TESTING.md#45-session-tracking-tests) pass, including S-17, concurrency and migrations.
- AC-017 through AC-020 pass.
- Database grep test proves no contents/emails/subjects stored.

---

## Phase 4 — Claude Code Integration

**Status: Mostly done.** Implemented and verified on Windows. The AC-027 test and checks on macOS and Linux remain ([status snapshot](#status-snapshot)).

**Goal:** automatic and manual repository awareness inside Claude Code.

| Deliverable | Requirements |
|---|---|
| Verification of every item in [docs/CLAUDE_INTEGRATION.md §10](docs/CLAUDE_INTEGRATION.md#10-verification-checklist), with results recorded | OQ-01, OQ-09, OQ-11 |
| `reposense hook claude-session-start`: input parsing, budget, session handling per source, protocol output, env export | FR-050, FR-051, FR-055 |
| `/reposense` skill template | FR-052 |
| `install claude` / `uninstall claude` with merge, backup, atomic write, manifest, dry-run | FR-053, FR-054, SEC-011 |
| Hook and installer tests; protocol contract fixtures | [TESTING.md §4.4](TESTING.md#44-claude-hook-testing) |

**Dependencies:** Phases 2 and 3 (hook uses Claude format and session diff).

**Completion criteria:**

- AC-026 through AC-030 pass.
- Manual smoke test with a real Claude Code installation on Windows, macOS and Linux: context appears at session start; `/reposense` works; uninstall leaves settings deep-equal to the pre-install state.
- [docs/CLAUDE_INTEGRATION.md](docs/CLAUDE_INTEGRATION.md) updated to reflect verified protocol; all **[VERIFY]** markers resolved or explicitly accepted.

---

## Phase 5 — Quality and Release (v0.1.0)

**Status: In progress** (2026-12-08). Done: CI matrix with Git 2.30 and per-PR plus nightly benchmarks (AC-033 met on all three OSes); AC traceability check; `npm audit` clean; tarball install smoke test on 3 OSes in CI (it found and fixed a missing `bin` shebang); version 0.1.0; documentation pass; CHANGELOG `0.1.0` entry. Remaining: the tag and GitHub release. Deferred to the next release (CHANGELOG): FR-040 (terminal color), FR-041 (published JSON Schema), FR-025 (file overlap); the macOS/Linux Claude Code check follows the release. npm registry publish, provenance and WSL verification also come after v0.1.0.

**Goal:** a trustworthy first public release.

| Deliverable | Requirements |
|---|---|
| Full CI matrix (OS × Node × minimum Git), nightly large-repo benchmarks | NFR-001–NFR-005, [TESTING.md §7, §9](TESTING.md#7-cross-platform-testing) |
| AC traceability check enforced in CI | [TESTING.md §10](TESTING.md#10-coverage-and-acceptance) |
| Large repository measurements and tuning | OQ-08 |
| Documentation pass: remove "Planned" labels only for shipped features; update USER_GUIDE, INSTALLATION, CLI_REFERENCE, TROUBLESHOOTING | Doc standards |
| Packaging: package name check, `files` whitelist, tarball smoke test on 3 OSes, npm provenance | OQ-13, SEC-014 |
| `npm audit` clean (runtime) | SEC-014 |
| CHANGELOG `0.1.0` entry, git tag, GitHub release | — |
| WSL manual verification | OQ-06 |

**Dependencies:** Phase 4.

**Completion criteria:** all release criteria in [PRD.md §21](PRD.md#21-release-criteria-v010) are met.

---

## Future Phases (post-v0.1.0, not committed)

Ordered by current priority. Each requires PRD updates and, where noted, an ADR before implementation.

| Phase | Scope | Requirements | Prerequisites |
|---|---|---|---|
| F1 — Remote freshness and fetch | Per-ref freshness via reflogs; opt-in `reposense fetch` / `--fetch` | FR-100, OQ-05 | ADR amending ADR-0003 and ADR-0005; [SECURITY.md §14](SECURITY.md#14-future-state-modifying-features) |
| F2 — Merge detection | Squash/rebase-merge detection via patch IDs (`git cherry`) | FR-106 | Performance evaluation |
| F3 — GitHub integration | Pull request status per branch | FR-101 | ADR (network access, auth) |
| F4 — Codex integration | Adapter + installer | FR-102 | Codex extension mechanism research |
| F5 — Cursor integration | Adapter + installer | FR-102 | Cursor extension mechanism research |
| F6 — VS Code extension | Imports core library; status bar and panel | FR-102 | Library API stabilization |
| F7 — Multi-agent coordination | Shared awareness of which session works on which branch/files; overlap warnings across agents | FR-103 | Session model extension |
| F8 — Conflict prediction | Merge simulation | FR-026, OQ-10 | ADR on object writes |
| F9 — AI-powered insights | Optional summaries via a configured provider | FR-104 | ADR amending ADR-0003; [SECURITY.md §16](SECURITY.md#16-future-ai-provider-data-handling) |
| F10 — Repository health analytics | Trends over stored scans (staleness, churn, divergence) | FR-105 | Retention policy review |
| F11 — MCP server | Agent-agnostic access (plugin packaging shipped early: [ADR-0008](docs/decisions/0008-claude-code-plugin-distribution.md)) | — | [docs/CLAUDE_INTEGRATION.md §12](docs/CLAUDE_INTEGRATION.md#12-future-work) |

## Recommended Next Step

Close the gaps before starting Phase 5, in this order:

1. ~~**Quick fix:** remove the stray `reposense: error:` line after `--help` and `--version`.~~ Done 2026-12-07.
2. ~~**Phase 3 correctness:** ancestry checks, newly merged, retention, S-17/AC-018–AC-020 tests.~~ Done 2026-12-07; the `HISTORY_REWRITTEN` finding followed on 2026-12-08.
3. **Phase 4:** repeat the real Claude Code checks on macOS and Linux.
4. ~~**Test coverage:** acceptance tests for every PRD criterion, a traceability check, a coverage gate, Node 24 and Git 2.30 CI jobs.~~ Done 2026-12-07. AC-033 benchmarks followed on 2026-12-08 (all platforms within budget in CI). AC-016 (FILE_OVERLAP, MVP-should) is deferred past v0.1.0 and stays in `tests/acceptance-pending.json`.
5. **Phase 5:** ~~benchmarks (AC-033), packaging and an `npm pack` smoke test, a docs pass~~ (done 2026-12-08), then the v0.1.0 release.

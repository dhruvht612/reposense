# AGENTS.md — Instructions for AI Coding Agents

This file is for Claude Code and any other AI coding agent working on the RepoSense codebase. Human contributors should read [CONTRIBUTING.md](CONTRIBUTING.md); the rules here apply to them too.

## 1. Project Overview

RepoSense is a local-first, **read-only** Git intelligence CLI and library written in TypeScript for Node.js. It analyzes a Git repository with the Git CLI and reports repository state, branch synchronization, recent changes, and changes since the previous session. Claude Code is the first integration (SessionStart hook + `/reposense` skill); the core must stay agent-independent.

**Current phase:** see [ROADMAP.md](ROADMAP.md). Phases 1–4 and the dashboard MVP are implemented with known gaps, and Phase 5 (release) has not started. The [status snapshot](ROADMAP.md#status-snapshot) lists what remains.

## 2. Read Before You Write

Before implementing anything, read the documents relevant to the task. At minimum:

| Task | Read first |
|---|---|
| Any task | This file, [PRD.md](PRD.md) (requirement IDs), [ARCHITECTURE.md](ARCHITECTURE.md) |
| Git invocation, analyzers | [TECHNICAL_SPEC.md §7](TECHNICAL_SPEC.md#7-git-subprocess-execution), [SECURITY.md](SECURITY.md), [docs/BRANCH_ANALYSIS.md](docs/BRANCH_ANALYSIS.md) |
| CLI commands, options, output | [TECHNICAL_SPEC.md §5–6, §12](TECHNICAL_SPEC.md#5-cli-design), [docs/CLI_REFERENCE.md](docs/CLI_REFERENCE.md) |
| Storage, sessions | [DATA_MODEL.md](DATA_MODEL.md), [docs/SESSION_TRACKING.md](docs/SESSION_TRACKING.md) |
| Claude Code integration | [docs/CLAUDE_INTEGRATION.md](docs/CLAUDE_INTEGRATION.md), [SECURITY.md §12](SECURITY.md#12-hook-installation-security) |
| Tests | [TESTING.md](TESTING.md) |
| Anything touching a decision | [DECISIONS.md](DECISIONS.md) and the relevant ADR |

If the documents do not answer your question, or contradict each other, **stop and ask** (or open an issue) instead of guessing. Do not invent behavior that the documents leave undefined; propose a documentation change first.

## 3. Architectural Boundaries

These are hard rules. Violations are rejected in review and caught by lint.

1. **Only `src/git/` spawns processes.** Only it imports `execa`. Nothing calls `child_process` directly.
2. **Only `src/storage/` imports `node:sqlite`** ([ADR-0007](docs/decisions/0007-node-sqlite-instead-of-better-sqlite3.md)).
3. **The core is agent-independent.** `src/{core,session,analyzers,git,storage,formatters,config,schemas}` must never import `src/cli` or `src/integrations`. Agent-specific code lives only in `src/integrations/<agent>/`.
4. **Analyzers report facts; `src/core` decides findings and severity.**
5. **Formatters are pure** (`report → string`), no I/O.
6. **`src/schemas` (Zod) is the source of truth for types.** Derive TypeScript types with `z.infer`; do not hand-write parallel interfaces.
7. **stdout carries only the report.** All logs go to stderr through the logger.
8. **Git is the source of truth** ([ADR-0002](docs/decisions/0002-git-cli-as-source-of-truth.md)). Do not reimplement Git logic (ref parsing, reachability, packfile reading). Do not cache Git results across runs except the session snapshots defined in [DATA_MODEL.md](DATA_MODEL.md).

Module dependency diagram: [ARCHITECTURE.md §3](ARCHITECTURE.md#3-module-boundaries).

## 4. Git Execution Safety (non-negotiable)

- **Never** add a state-modifying Git command to the codebase. The forbidden list is in [SECURITY.md §2](SECURITY.md#2-read-only-by-default-behavior): reset, clean, branch deletion, checkout/switch, merge, rebase, commit, staging, pull, push, fetch, stash, and others.
- New Git invocations must fit the allowlist in [TECHNICAL_SPEC.md §7.3](TECHNICAL_SPEC.md#73-subcommand-allowlist). Extending the allowlist requires (a) proof the invocation is read-only, (b) updating TECHNICAL_SPEC §7.3 and the runner tests in the same change.
- Always pass arguments as arrays. Never `shell: true`. Never build command strings.
- Use fully-qualified refs (`refs/heads/x`) for repository-derived names; put user refs after `--end-of-options` and paths after `--`.
- Keep the hardening options from [TECHNICAL_SPEC.md §7.2](TECHNICAL_SPEC.md#72-invocation) on every call.
- Every Git call needs a timeout and respects the analysis deadline.
- When testing, mutate **only** synthetic repositories created by the test helpers in a temporary directory. Never run state-changing Git commands against the RepoSense working copy itself or any user repository.
- When working in this repository as an agent, do not run destructive Git commands (reset, clean, force push, branch deletion) unless the user explicitly asks.

## 5. Security Requirements

Follow [SECURITY.md](SECURITY.md) in full. In particular:

- Validate all external input with Zod ([TECHNICAL_SPEC.md §9](TECHNICAL_SPEC.md#9-input-validation)).
- Redact secrets and strip URL credentials ([SECURITY.md §7](SECURITY.md#7-secret-redaction)) before display, storage, or logging.
- Sanitize repository text for terminal, Markdown and Claude outputs ([SECURITY.md §8](SECURITY.md#8-untrusted-repository-text)).
- Never store file contents, diffs, commit messages or author emails.
- No network access, no telemetry, no new network-capable dependencies.
- The hook must always exit 0 and stay within its time budget.

## 6. Coding Conventions

- **Language:** TypeScript, ESM, `strict` plus the flags in [TECHNICAL_SPEC.md §2](TECHNICAL_SPEC.md#2-typescript-configuration).
- **Naming:** files `kebab-case.ts`; types/classes `PascalCase`; functions/variables `camelCase`; constants `UPPER_SNAKE_CASE`; finding codes `UPPER_SNAKE_CASE`; error codes `E_UPPER_SNAKE`.
- **Functions over classes** unless state is genuinely needed (e.g. `GitRunner` holds resolved path and capabilities).
- **No `any`.** Use `unknown` and narrow. No non-null assertions (`!`) except in tests.
- **Errors:** throw `RepoSenseError` with a catalogued code ([TECHNICAL_SPEC.md §10](TECHNICAL_SPEC.md#10-error-handling)); analyzers return `AnalyzerResult` instead of throwing for expected failures.
- **Async:** no floating promises; bounded concurrency via the shared limiter.
- **Determinism:** sort outputs explicitly (NFR-007). Never depend on object key order from Git output.
- **No premature abstraction:** no interfaces with a single implementation, no plugin systems, no config options without a requirement behind them.
- **Comments** explain *why*, especially for Git semantics; link to [docs/BRANCH_ANALYSIS.md](docs/BRANCH_ANALYSIS.md) sections where relevant.
- **Requirement traceability:** reference requirement IDs (e.g. `// FR-014`) at the implementation point of non-obvious behavior, and in test names.

## 7. TypeScript Standards

```ts
// Good: schema is the source of truth
export const BranchSyncSchema = z.object({
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  status: z.enum(['synchronized', 'ahead', 'behind', 'diverged', 'unrelated']),
});
export type BranchSync = z.infer<typeof BranchSyncSchema>;

// Good: exhaustive handling
function label(s: BranchSync['status']): string {
  switch (s) {
    case 'synchronized': return 'synchronized';
    case 'ahead': return 'ahead';
    case 'behind': return 'behind';
    case 'diverged': return 'diverged';
    case 'unrelated': return 'unrelated';
  }
}
```

- Use discriminated unions for results and states.
- Use `readonly` for report data structures.
- Prefer `node:` built-ins (`node:path`, `node:fs/promises`, `node:util`) over dependencies.

## 8. Dependency Management

- Runtime dependencies are fixed by [TECHNICAL_SPEC.md §4](TECHNICAL_SPEC.md#4-dependency-responsibilities): `commander`, `execa`, `zod`. Session storage uses the built-in `node:sqlite`.
- **Do not add a runtime dependency** without a decision record in [DECISIONS.md](DECISIONS.md) explaining why built-ins and existing dependencies are insufficient.
- Dev dependencies may be added when needed for tooling; keep them minimal and explain in the PR.
- Never add a Git library (`simple-git`, `isomorphic-git`, `nodegit`) or an HTTP client.
- Commit `package-lock.json` changes together with `package.json` changes.

## 9. Testing Requirements

- **No feature is complete without tests.** Write tests before or alongside the implementation.
- Every MVP requirement's acceptance criteria ([PRD.md §17](PRD.md#17-acceptance-criteria)) must have at least one test that references the `AC-xxx` ID in its name.
- Analyzer behavior is tested against **real Git** in synthetic repositories built by `tests/helpers` ([TESTING.md §5](TESTING.md#5-synthetic-repository-scenarios)); parsers are unit-tested with captured fixtures.
- Any command you add or change must be covered by the read-only guard test ([TESTING.md §4.6](TESTING.md#46-read-only-guard-tests)).
- Tests must be isolated from the developer's global Git config (`GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`) and must pass on Windows, macOS and Linux.
- Run before declaring completion: `npm run lint`, `npm run typecheck`, `npm test`.

## 10. Documentation Requirements

Update documentation **in the same change** whenever you change:

| You changed | Update |
|---|---|
| A command, option, default, output, or exit code | [docs/CLI_REFERENCE.md](docs/CLI_REFERENCE.md), [TECHNICAL_SPEC.md](TECHNICAL_SPEC.md), [docs/USER_GUIDE.md](docs/USER_GUIDE.md) if user-visible |
| Report/JSON schema or stored data | [DATA_MODEL.md](DATA_MODEL.md) (and bump `schemaVersion` rules per NFR-010) |
| Branch semantics | [docs/BRANCH_ANALYSIS.md](docs/BRANCH_ANALYSIS.md) |
| Session behavior | [docs/SESSION_TRACKING.md](docs/SESSION_TRACKING.md) |
| Claude integration | [docs/CLAUDE_INTEGRATION.md](docs/CLAUDE_INTEGRATION.md) |
| Module structure or data flow | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Any security-relevant behavior | [SECURITY.md](SECURITY.md) |
| Anything user-visible | [CHANGELOG.md](CHANGELOG.md) under `Unreleased` |
| A feature moves from planned to implemented | Remove "Planned" labels in [README.md](README.md), [docs/USER_GUIDE.md](docs/USER_GUIDE.md), [docs/INSTALLATION.md](docs/INSTALLATION.md) |

Never document unimplemented behavior as implemented.

## 11. Architecture Decisions

- Established decisions are listed in [DECISIONS.md](DECISIONS.md). **Do not silently change them** — not the language, runtime, libraries, storage engine, read-only policy, local-first policy, or module boundaries.
- To change a decision: write a new ADR in `docs/decisions/` with status `Proposed`, reference the ADR it would supersede, and get human approval before implementing.
- Open technical questions (`OQ-xx`) in [DECISIONS.md](DECISIONS.md#open-technical-questions) have recommended approaches. Implement the recommendation unless you find evidence against it; if you do, record the evidence in the OQ entry and ask.
- Items marked **[VERIFY]** (e.g. Claude Code hook protocol details) must be checked against official documentation before you rely on them; record what you verified and where.

## 12. Definition of Done

A change is done when **all** of these are true:

- [ ] It implements requirements with IDs from [PRD.md](PRD.md), or a documented bug fix.
- [ ] It respects the boundaries in §3 and the Git safety rules in §4.
- [ ] Tests cover the behavior, including error and edge cases from [TESTING.md](TESTING.md); acceptance-criteria tests reference `AC-xxx`.
- [ ] `npm run lint`, `npm run typecheck`, and `npm test` pass locally; CI passes on Windows, macOS and Linux.
- [ ] The read-only guard test covers any new or changed command.
- [ ] Documentation is updated per §10, including [CHANGELOG.md](CHANGELOG.md).
- [ ] No new runtime dependency without a decision record.
- [ ] No unresolved `TODO` without a linked issue.
- [ ] Output is deterministic and respects caps and the hook budget.

## 13. Working Style for Agents

- Work in small, reviewable changes that map to one roadmap deliverable.
- State which requirement IDs a change implements in the commit body and PR description.
- When a requirement seems wrong or impossible (for example, Git behaves differently than documented), report it with evidence; do not quietly implement something else.
- Prefer the simplest implementation that satisfies the documented requirement.

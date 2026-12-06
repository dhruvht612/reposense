# ADR-0002: Git CLI as the Source of Truth

- Status: Accepted
- Date: 2026-12-06
- Deciders: RepoSense maintainers
- Related: [ARCHITECTURE.md §6](../../ARCHITECTURE.md#6-git-execution-architecture) · [TECHNICAL_SPEC.md §7](../../TECHNICAL_SPEC.md#7-git-subprocess-execution) · [docs/BRANCH_ANALYSIS.md](../BRANCH_ANALYSIS.md)

## Context

RepoSense's value depends on being *correct* about repository state. Git's on-disk format has many variants (packed refs, reftable, loose and packed objects, commit-graph, multi-pack index, worktrees, sparse checkout, partial clones, replace refs, shallow clones, `safe.directory`, filesystem monitors). Reimplementing or partially reimplementing these semantics is a common source of subtle errors.

Users also expect RepoSense to agree with what `git status` and `git log` tell them.

## Decision

- RepoSense obtains **all** repository information by running the installed **Git CLI** with machine-readable output formats (`--porcelain=v2`, `-z`, `--format` with NUL separators), via Execa, through a single hardened runner.
- RepoSense does **not** read Git's internal files to derive repository state, with narrowly scoped exceptions where Git offers no read-only command: existence checks of operation markers located via `git rev-parse --git-path` (e.g. `MERGE_HEAD`, `rebase-merge/`) and the modification time of `FETCH_HEAD`.
- RepoSense does **not** persist copies of Git history. The session database stores ref names and object IDs; commit details are re-read from Git when needed.
- Minimum Git version: 2.30, with capability detection for newer features.

## Alternatives Considered

| Option | Pros | Cons |
|---|---|---|
| **Git CLI via Execa** (chosen) | Always matches the user's Git behavior and config; supports every repository format the user's Git supports; porcelain formats are stable by contract. | Process spawn overhead (notably on Windows); must parse text; must defend against repository config that executes programs ([SECURITY.md §5](../../SECURITY.md#5-repository-configuration-hardening)). |
| `isomorphic-git` (pure JS) | No subprocesses; portable. | Incomplete support for some formats and features (e.g. worktrees, reftable, partial clones); results can differ from real Git. |
| `nodegit` (libgit2 bindings) | In-process; fast. | Native build burden; libgit2 lags Git features; project maintenance concerns. |
| `simple-git` wrapper | Convenient API over the CLI. | Extra dependency; less control over arguments, environment and hardening; we need a strict allowlist anyway. |
| Reading `.git` directly | Fastest. | Re-implements Git; brittle across formats; high error risk. |

## Consequences

- Performance work focuses on minimizing process count (batched `for-each-ref`, capability-detected atoms) rather than caching.
- Git must be installed; absence is a clear error (exit 4).
- Correctness tests compare RepoSense results with direct Git output in synthetic repositories ([TESTING.md](../../TESTING.md)).
- The Git runner is the security perimeter for subprocess execution and must enforce the allowlist and hardening options.
- Behavior differences between Git versions are handled by capability detection, and the CI matrix includes the minimum supported Git version.

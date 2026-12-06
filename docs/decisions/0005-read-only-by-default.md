# ADR-0005: Read-Only by Default

- Status: Accepted
- Date: 2026-12-06
- Deciders: RepoSense maintainers
- Related: [SECURITY.md §2 and §14](../../SECURITY.md#2-read-only-by-default-behavior) · [TECHNICAL_SPEC.md §7.3](../../TECHNICAL_SPEC.md#73-subcommand-allowlist)

## Context

RepoSense runs automatically at the start of AI coding sessions, in any repository, without the user watching. Any state-changing Git operation run in that context — even a "helpful" one such as fetching, pruning, or switching branches — could lose work, surprise the user, trigger hooks or credential prompts, or be abused through repository content and prompt injection. Users and agents must be able to run RepoSense with zero risk to their repository.

## Decision

- RepoSense **never modifies Git state**: no reset, clean, branch deletion, checkout/switch, merge, rebase, commit, staging, pull, push, fetch, stash, tag, config changes, worktree changes, garbage collection, or object writes (including `merge-tree`).
- This is enforced technically by a subcommand **allowlist** in the single Git runner, plus `--no-optional-locks`, and verified by read-only guard tests on every command and scenario.
- Reports may *suggest* state-changing commands only as clearly labelled user actions; RepoSense never runs them.
- RepoSense's own writes are limited to its home directory (config, database, backups) and, on explicit `install`/`uninstall`, Claude Code configuration files.
- Any future state-modifying feature requires a new ADR amending this one and must meet the authorization requirements in [SECURITY.md §14](../../SECURITY.md#14-future-state-modifying-features).

## Alternatives Considered

| Option | Pros | Cons |
|---|---|---|
| **Strict read-only** (chosen) | Zero risk to user work; simple trust story; safe under prompt injection. | Cannot refresh remote data; users run fixes themselves. |
| Read-only except automatic `fetch` | Fresher remote data. | Network, credentials prompts, latency, ref writes, hook surprises. |
| Offer fix-up actions with confirmation (e.g. delete merged branches) | Convenience. | Scope creep into a Git client; confirmation fatigue; agents might auto-confirm. Possible later via §14. |
| Denylist instead of allowlist | Less upfront work. | New or obscure write commands slip through. |

## Consequences

- Remote freshness is reported honestly instead of fixed automatically.
- The allowlist must be extended deliberately, with proof of read-only behavior, and is part of security review.
- Tests must mutate only synthetic repositories.
- The product positioning is clear: RepoSense informs; Git and the user act.

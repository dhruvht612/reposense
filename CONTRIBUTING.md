# Contributing to RepoSense

Thank you for your interest in RepoSense. The project is in its **pre-implementation phase**: the documentation foundation is complete and Phase 1 (Git intelligence core) is next. See [ROADMAP.md](ROADMAP.md).

AI coding agents: read [AGENTS.md](AGENTS.md); its rules apply to every contribution.

## 1. Before You Start

- Read [PRD.md](PRD.md) (what and why), [ARCHITECTURE.md](ARCHITECTURE.md) (how), and [SECURITY.md](SECURITY.md) (what must never happen).
- Check open issues and the roadmap; for anything larger than a small fix, open an issue first to agree on the approach.
- Proposals that change an established decision (language, libraries, storage, read-only policy, local-first policy, module boundaries) need an ADR ([DECISIONS.md](DECISIONS.md)).

## 2. Development Setup

> The project scaffolding is created in Phase 1. These steps describe the intended setup.

Prerequisites:

- Node.js ≥ 22.13 (an LTS line) and npm
- Git ≥ 2.30

```bash
git clone https://github.com/<owner>/reposense.git
cd reposense
npm ci
npm run build
npm test
```

Useful scripts (planned, see [TECHNICAL_SPEC.md §3](TECHNICAL_SPEC.md#3-package-management)):

| Script | Purpose |
|---|---|
| `npm run build` | Compile TypeScript to `dist/` |
| `npm run build:plugin` | Rebuild the Claude Code plugin bundle (`plugin/dist/`, `plugin/web/`). Run it after changing `src/` or `web/` and commit the result; CI fails on a stale bundle ([ADR-0008](docs/decisions/0008-claude-code-plugin-distribution.md)). |
| `npm run typecheck` | Type-check sources and tests |
| `npm run lint` | ESLint (including module-boundary rules) |
| `npm run format` | Prettier |
| `npm test` | Vitest, all layers |
| `npm run bench` | Benchmarks |

Run the CLI from source without installing globally:

```bash
node dist/cli/index.js scan --cwd /path/to/some/repo
```

Try the plugin from your working copy: `npm run build:plugin`, then `claude --plugin-dir ./plugin`. Check it with `claude plugin validate ./plugin --strict`.

Use a disposable `REPOSENSE_HOME` during development to keep your real session database clean:

```bash
REPOSENSE_HOME=$(mktemp -d) node dist/cli/index.js scan
```

## 3. Branch Naming

`<type>/<short-description>`, lowercase, hyphen-separated:

| Type | Use |
|---|---|
| `feat/` | New functionality (`feat/branch-analyzer`) |
| `fix/` | Bug fix (`fix/detached-head-crash`) |
| `docs/` | Documentation only |
| `test/` | Tests only |
| `refactor/` | No behavior change |
| `perf/` | Performance |
| `chore/` | Tooling, dependencies, CI |

## 4. Commit Messages

[Conventional Commits](https://www.conventionalcommits.org/):

```text
feat(analyzers): detect upstream gone state

Parse %(upstream:track) "gone" and report upstream.state = gone.

Implements: FR-014
Tests: AC-010
```

- Types: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `chore`, `ci`, `build`.
- Scopes: `cli`, `core`, `session`, `analyzers`, `git`, `storage`, `formatters`, `config`, `schemas`, `claude`, `docs`, `deps`.
- Imperative mood, ≤ 72-character subject.
- Reference requirement and acceptance-criteria IDs in the body.
- Breaking changes: `!` after the type and a `BREAKING CHANGE:` footer.

## 5. Pull Request Process

1. Keep PRs focused on one roadmap deliverable or fix.
2. Fill in the PR description:
   - What and why; linked issue.
   - Requirement IDs implemented (FR/NFR/SEC/UX) and acceptance criteria covered (AC).
   - Documentation updated (list files) — or why none was needed.
   - Security considerations: new Git invocations? new inputs? new file writes?
3. CI must pass on all platforms.
4. At least one maintainer approval. Changes to `src/git/runner.ts` (allowlist/hardening), `src/integrations/*/install*`, redaction, or `SECURITY.md` need a second reviewer.
5. Squash-merge with a Conventional Commit title.

## 6. Coding Standards

Summarized from [AGENTS.md §3–§8](AGENTS.md#3-architectural-boundaries):

- TypeScript strict, ESM, no `any`, Zod schemas as the source of types.
- Respect module boundaries: only `src/git` spawns processes; only `src/storage` uses SQLite; the core never imports integrations.
- Git: allowlisted read-only invocations only, argument arrays, no shell, hardening options, timeouts.
- stdout is for reports only; logs go to stderr.
- No new runtime dependencies without a decision record.
- Prefer simple, explicit code; comment the *why* of Git semantics.

## 7. Testing Expectations

See [TESTING.md](TESTING.md). In short:

- New behavior needs tests; bug fixes need a regression test.
- Analyzer tests use real Git in synthetic repositories built with the test helpers — never your own repositories.
- New or changed commands must be covered by the read-only guard test.
- Tests must pass on Windows, macOS and Linux; avoid POSIX-only assumptions (paths, shells, permissions) unless the test is explicitly platform-gated.
- Name acceptance tests with their `AC-xxx` ID.

## 8. Documentation Expectations

- Update documentation in the same PR as the behavior change ([AGENTS.md §10](AGENTS.md#10-documentation-requirements) has the mapping).
- Add user-visible changes to [CHANGELOG.md](CHANGELOG.md) under `Unreleased`.
- Never describe unimplemented features as available; use "Planned" labels.
- Use relative links; keep terminology consistent with the [glossary](PRD.md#appendix-a-glossary).

## 9. Reporting Issues

**Bugs** — include:

- RepoSense version (`reposense --version`), Node.js version, Git version (`git --version`), OS.
- Command run and full output (use `--debug`; check it for anything sensitive before posting — RepoSense redacts known secret patterns but cannot guarantee it).
- Expected vs. actual result, and what `git status` / `git branch -vv` report for the same repository if relevant.
- For incorrect analysis, the smallest sequence of Git commands that recreates the repository state is the most useful reproduction.

**Feature requests** — describe the problem first, then the proposed solution; mention which persona/use case in [PRD.md](PRD.md) it serves.

**Security issues** — do not open a public issue; follow [SECURITY.md §18](SECURITY.md#18-reporting-a-vulnerability).

## 10. Code Review Guidelines

Reviewers check, in this order:

1. **Safety:** any path to a state-modifying Git command? shell usage? unvalidated input? secrets in output/logs/DB? network access?
2. **Correctness:** matches the definitions in [docs/BRANCH_ANALYSIS.md](docs/BRANCH_ANALYSIS.md) and the specs; edge cases from [TESTING.md §5](TESTING.md#5-synthetic-repository-scenarios) considered.
3. **Boundaries:** module rules respected; no agent-specific logic in core.
4. **Tests:** meaningful assertions against real Git; guard test coverage; cross-platform.
5. **Documentation:** updated and consistent; CHANGELOG entry.
6. **Simplicity:** no speculative abstraction or configuration.

Review comments should be specific and actionable; label non-blocking suggestions as such (`nit:`). Authors respond to every comment before merging.

## 11. Code of Conduct

Be respectful and constructive. Harassment or discrimination is not tolerated. Maintainers may remove comments or contributors that violate this expectation. (A formal Code of Conduct document may be adopted before the repository is publicized.)

## 12. License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).

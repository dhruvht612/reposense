# Changelog

All notable changes to RepoSense will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0.0, minor versions may contain breaking changes; they will be called out explicitly.

No version of RepoSense has been released yet.

## [Unreleased]

### Added

- Documentation foundation (Phase 0): product requirements ([PRD.md](PRD.md)), architecture ([ARCHITECTURE.md](ARCHITECTURE.md)), technical specification ([TECHNICAL_SPEC.md](TECHNICAL_SPEC.md)), data model ([DATA_MODEL.md](DATA_MODEL.md)), security model ([SECURITY.md](SECURITY.md)), testing strategy ([TESTING.md](TESTING.md)), roadmap ([ROADMAP.md](ROADMAP.md)), agent instructions ([AGENTS.md](AGENTS.md)), contributing guide ([CONTRIBUTING.md](CONTRIBUTING.md)), decision index and ADRs 0001–0005 ([DECISIONS.md](DECISIONS.md)), and user/integration guides in [docs/](docs/).
- Git intelligence core (`src/analyzers/`, `src/git/`): repository discovery, default-branch detection, branch synchronization, working-tree status, recent history, and derived findings. Every Git invocation goes through the read-only allowlist.
- CLI (`src/cli/`): `scan`, `status`, `branches`, `compare`, `history`, and `since-last-session`, with terminal, JSON, Markdown and Claude output formats.
- Local web dashboard (`src/dashboard/`, `web/`): `reposense dashboard` serves a loopback-only UI with a one-time token, read-only JSON APIs, and pages for overview, branches, history, changes, and recorded sessions.
- Session foundation (`src/session/`, `src/storage/`): SQLite storage with the initial migration, session identity/baseline selection, scan recording (`scan --no-record` disables it), conservative session diffing, and `since-last-session`. Session comparison uses Git ancestry when available and otherwise reports changed refs conservatively.
- Zod schemas and report contracts (`src/schemas/`) shared by every command and formatter.
- Synthetic-repository integration tests for the Git runner and `scan`, plus parser/input unit tests.

### Changed

- README now marks all features as planned, links the documentation suite, and replaces Chalk with Node's built-in `util.styleText` in the planned technology stack.

<!--
Template for future releases:

## [0.1.0] - YYYY-MM-DD

### Added
### Changed
### Deprecated
### Removed
### Fixed
### Security

[Unreleased]: https://github.com/<owner>/reposense/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/<owner>/reposense/releases/tag/v0.1.0
-->


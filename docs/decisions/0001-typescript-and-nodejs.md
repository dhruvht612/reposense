# ADR-0001: TypeScript and Node.js

- Status: Accepted
- Date: 2026-12-06
- Deciders: RepoSense maintainers
- Related: [DECISIONS.md](../../DECISIONS.md) · [TECHNICAL_SPEC.md §1–4](../../TECHNICAL_SPEC.md#1-supported-nodejs-version-policy)

## Context

RepoSense is a CLI and library that must:

- run on Windows, macOS and Linux;
- be installable by developers who already use JavaScript tooling and Claude Code (which is itself distributed through npm);
- spawn Git subprocesses and parse their output reliably;
- start quickly, because the Claude Code SessionStart hook runs it at the beginning of every session;
- expose a typed report contract (JSON schema) to other tools and future editor integrations such as a VS Code extension, which run on Node.js.

## Decision

Implement RepoSense in **TypeScript** (strict mode, ESM) targeting **Node.js** LTS lines, minimum 22.12, distributed as an npm package with a `reposense` binary. Use Commander.js for the CLI, Execa for subprocesses, Zod for validation and schemas, better-sqlite3 for storage and Vitest for tests.

## Alternatives Considered

| Option | Pros | Cons |
|---|---|---|
| **TypeScript / Node.js** (chosen) | Same ecosystem as Claude Code and VS Code extensions; npm distribution; strong typing with Zod-derived types; good subprocess libraries; large contributor pool. | Requires Node.js on the user's machine; Node startup (~50–100 ms) adds to hook latency; native module (better-sqlite3) complicates installation. |
| Go | Single static binary; fast startup; easy cross-compilation. | Separate ecosystem from the planned VS Code integration; core library not importable from Node; fewer contributors familiar with both Go and the agent tooling. |
| Rust | Fast; single binary; could use `gitoxide`. | Higher contribution barrier; slower iteration for an MVP; library reuse from Node needs bindings. |
| Python | Familiar; good scripting. | Packaging and virtual-environment friction on Windows; slower startup; weaker typing story for a public JSON contract. |
| Bun or Deno runtime | Faster startup; built-in TypeScript. | Smaller install base among target users; native-module compatibility (better-sqlite3) differs; Node remains the common denominator. |

## Consequences

- Users need Node.js ≥ 22.12 for npm installation. A standalone binary (e.g. Node single-executable applications) may be evaluated later.
- Startup time must be managed: lean entry point, lazy loading of storage and integration modules (see [TECHNICAL_SPEC.md §13](../../TECHNICAL_SPEC.md#13-performance-requirements)).
- The core can be imported directly by a future VS Code extension.
- `better-sqlite3` introduces native-binary risk on new Node releases; mitigated by graceful degradation ([OQ-07](../../DECISIONS.md#open-technical-questions)).
- Strict TypeScript settings and Zod schemas give one source of truth for the report contract.

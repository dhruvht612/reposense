# ADR-0006: Local Web Dashboard

- Status: Accepted
- Date: 2026-12-06
- Deciders: RepoSense maintainers
- Related: [PRD.md §10.9](../../PRD.md#109-local-web-dashboard) · [ARCHITECTURE.md §5.1](../../ARCHITECTURE.md#51-local-dashboard-architecture) · [SECURITY.md §19](../../SECURITY.md#19-local-web-dashboard-security) · [TECHNICAL_SPEC.md §6.11](../../TECHNICAL_SPEC.md#611-reposense-dashboard) · Amends: [PRD.md §8](../../PRD.md#8-non-goals) ("No graphical user interface in the MVP")

## Context

The MVP was planned as a CLI plus a Claude Code integration, and the PRD listed "no graphical user interface" as a non-goal. The product direction now adds a second primary interface: a **local web dashboard** for developers who want to explore branch synchronization, history, working-tree changes, findings and session history visually.

A dashboard creates several new risks that the CLI does not have:

- It runs a network server, even if only on the local machine. Other websites in the user's browser could call it (cross-site request forgery, DNS rebinding), and so could other users of a shared machine.
- It is a second consumer of the core. Without care, Git logic could be duplicated in frontend code.
- It needs a frontend toolchain (React, a bundler, CSS tooling). That conflicts with "no bundler in the MVP" ([TECHNICAL_SPEC.md §2](../../TECHNICAL_SPEC.md#2-typescript-configuration)) and with the rule against new runtime dependencies (NFR-012).

## Decision

1. **The dashboard is an interface layer, like the CLI.** The API server lives in `src/dashboard/` and the frontend in `web/`. The API server calls the same use cases as the CLI (`src/core`, `src/session`). It never runs Git itself and never imports Execa or better-sqlite3. The frontend only renders API responses; it performs no Git analysis. No core module imports `src/dashboard`.
2. **HTTP server: `node:http`, not Fastify.** The API has about 15 JSON routes plus static files. Zod already validates input and output. `node:http` covers this in about 300 lines, with no new runtime dependency. Fastify was the preferred option in the product brief, but it would add about 40 transitive runtime packages to a tool whose security model depends on a small dependency surface (NFR-012, SEC-014). We would revisit this if the API grows to need plugins, streaming, or schema-driven routing.
3. **Frontend stack: React, TypeScript, Vite, Tailwind CSS, Lucide icons and Recharts.** All of them are **devDependencies**. `npm run build` bundles them into static files under `dist/web/`, and the published package ships those files. So the runtime dependency list (commander, execa, zod, better-sqlite3) is unchanged. Vite bundles **only** the browser code; the Node code is still compiled with `tsc` alone, so the "no bundler" rule keeps applying to the CLI and core. **shadcn/ui is not adopted for now.** The dashboard needs no complex primitives such as dialogs, comboboxes or menus, so we wrote small Tailwind components in the same style instead. We would revisit this when such primitives are needed.
4. **Security model** (details in [SECURITY.md §19](../../SECURITY.md#19-local-web-dashboard-security)):
   - The server binds to `127.0.0.1` only. There is no option to bind to other interfaces.
   - Each run generates a random 256-bit token. It is printed only as part of the URL fragment (`#token=…`), which browsers never send to servers. Every `/api` request must carry `Authorization: Bearer <token>`.
   - The `Host` header must name the loopback address and the server's port (DNS-rebinding defense). Requests with any other `Origin` are rejected. No CORS headers are sent.
   - The API is read-only. Its only `POST` route triggers a new read-only scan. Requests cannot carry paths, Git arguments or commands. Refs and other inputs are validated with the same Zod schemas the CLI uses.
   - The available repositories are fixed when the server starts (the paths given to `reposense dashboard`). The API refers to them by opaque IDs only.
   - Scans are rate-limited: one at a time per repository, with a minimum interval between them.
   - Static files come from a fixed in-memory map built at startup. Responses carry a strict Content Security Policy, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and `X-Frame-Options: DENY`.
5. **Sessions:** one dashboard server run is one RepoSense session (`sessions.source = 'dashboard'`). Each scan it records has the trigger `dashboard-scan`. This amends the `CHECK` constraints in [DATA_MODEL.md §5.2](../../DATA_MODEL.md#52-table-definitions-migration-0001_initial) before the first migration ships.
6. **No browser auto-launch.** Only `src/git` may spawn processes ([ARCHITECTURE.md §3](../../ARCHITECTURE.md#3-module-boundaries)), so `reposense dashboard` prints the URL and the user opens it.

## Alternatives Considered

| Option | Pros | Cons |
|---|---|---|
| **`node:http` API + Vite-built React SPA, served by the CLI** (chosen) | Zero new runtime dependencies; one engine; one package; works offline. | Small amount of hand-written routing and static serving. |
| Fastify API | Mature routing, hooks, plugins. | ~40 transitive runtime packages; capabilities not needed for ~15 routes. |
| Separate backend application / monorepo packages | Clear separation. | Duplicated wiring, more packages and release coordination, risk of logic drift; contradicts D-02 (single package). |
| Server-rendered HTML without a frontend framework | Smallest footprint. | Harder to build the interactive filtering, detail views and charts required. |
| Electron/desktop app | Native feel. | Large runtime; out of scope for a local-first CLI tool. |
| Bind to all interfaces with an opt-in flag | Remote viewing. | Exposes repository metadata to the network; not needed. Can be revisited by a later ADR. |

## Consequences

- PRD gains FR-070 to FR-079, SEC-016 to SEC-021, UX-010 and AC-045 to AC-056. The "no GUI" non-goal is narrowed to "no GUI other than the local read-only dashboard".
- Build time increases (Vite build of `web/`). Install size increases by the bundled assets, about 1 MB.
- The architecture gains a third kind of interface. The ESLint boundary rules forbid core modules from importing `src/dashboard`, and forbid `web/` from importing anything in `src/` other than types from `src/schemas`.
- `scans.trigger` and `sessions.source` gain the dashboard values.
- The dashboard's security properties must be covered by automated tests: Host and Origin rejection, token enforcement, loopback binding, and rejection of paths or unknown parameters ([TESTING.md §4.8](../../TESTING.md#48-dashboard-api-tests)).

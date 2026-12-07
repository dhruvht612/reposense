# ADR-0007: Built-in `node:sqlite` instead of `better-sqlite3`

- Status: **Accepted** (maintainer approval 2026-12-07; implemented the same day)
- Date: 2026-12-07
- Deciders: RepoSense maintainers
- Related: [OQ-07](../../DECISIONS.md#oq-07--sqlite-native-module-availability-and-schema-migrations) · [ADR-0003](0003-local-first-architecture.md) · [TECHNICAL_SPEC.md §4](../../TECHNICAL_SPEC.md#4-dependency-responsibilities) · [DATA_MODEL.md §5](../../DATA_MODEL.md#5-scans-sessions-and-sqlite-schema) · [CLAUDE_INTEGRATION.md §11](../CLAUDE_INTEGRATION.md#11-future-work)
- Supersedes: the "Local database: SQLite via better-sqlite3" entry in [DECISIONS.md](../../DECISIONS.md#established-product-decisions) and the OQ-07 recommendation. It does not change ADR-0003: storage stays local SQLite.

## Context

RepoSense stores session snapshots in SQLite through `better-sqlite3`, a native module. That causes problems in three places:

1. **Claude Code plugin distribution.** The plugin plan ([CLAUDE_INTEGRATION.md §11](../CLAUDE_INTEGRATION.md#11-future-work)) needs RepoSense to run from the plugin directory. The official plugin docs ([plugins reference](https://code.claude.com/docs/en/plugins-reference), read 2026-12-07) describe no install or build step and no handling for native modules. The hook runs with the user's own `node`, so a bundled `better-sqlite3` binary must match that Node's ABI as well as the OS and CPU. A mismatch makes storage fail to load on the user's machine.
2. **npm installs.** Prebuilt binaries can lag new Node releases. The fallback build needs a C++ toolchain, which many Windows machines lack. We already hit native-build trouble in CI: `windows-latest` had to be pinned to `windows-2022`.
3. **Dependency surface.** It is our only native runtime dependency, and with its install-time helpers it is the largest third-party code we ship (NFR-012, SEC-014).

Node.js includes a SQLite binding, `node:sqlite`, that needs no native build of our own.

## Evidence (probe run 2026-12-07, Node v22.19.0, Windows 11)

A script exercised every `better-sqlite3` feature that `src/storage` uses:

| Need in `src/storage` | `better-sqlite3` today | `node:sqlite` result |
|---|---|---|
| Open a file database | `new Database(file)` | `new DatabaseSync(file)`: works |
| Pragmas (WAL, `synchronous`, `foreign_keys`, `busy_timeout`) | `db.exec` | `db.exec`: works; `journal_mode` reads back `wal` |
| Read and write `user_version` | `db.pragma(..., { simple: true })` | `db.prepare('PRAGMA user_version').get()`: works (no `.pragma()` helper) |
| Prepared statements, `get` / `all` / `run`, positional `?` | yes | works; a missing row returns `undefined` |
| Named parameters `@id` bound from `{ id }` | yes | works; `null` values work |
| Extra keys in the parameter object | ignored | **rejected** (`Unknown named parameter`). Callers must pass exact objects. |
| Transactions | `db.transaction(fn)` | no helper; `BEGIN` / `COMMIT` / `ROLLBACK` work, and rollback restores state |
| Row keys | column names (snake_case) | column names (snake_case); the existing `one()`/`many()` mapping applies unchanged |
| Integers | `number` | `number` (no BigInt for our value ranges) |
| Corrupt-file detection, for the quarantine path | throws `SqliteError` | throws with code `ERR_SQLITE_ERROR`, message "file is not a database" |
| Online backup, for migrations ([DATA_MODEL.md §9](../../DATA_MODEL.md#9-migration-strategy)) | `db.backup()` | module-level `backup()` function exists (not exercised) |
| Warnings | none | `ExperimentalWarning: SQLite is an experimental feature` on stderr once per process |

## Decision (proposed)

1. **Replace `better-sqlite3` with `node:sqlite`** (`DatabaseSync`). The change stays inside `src/storage`, which remains the only module allowed to import it. The ESLint rule that limits `better-sqlite3` imports moves to `node:sqlite`.
2. **Add a thin adapter in `src/storage/db.ts`** for the differences above:
   - `transaction(fn)` built from `BEGIN` / `COMMIT` / `ROLLBACK`.
   - `pragma` reads through `prepare(...).get()`.
   - Corrupt-database detection keyed on `ERR_SQLITE_ERROR`.
   - Insert helpers pass exact parameter objects.
3. **Suppress only that one warning.** Filter only the `ExperimentalWarning` whose message starts with `SQLite is an experimental feature`; never disable warnings globally. Hook stderr is invisible on exit 0 ([hooks docs](https://code.claude.com/docs/en/hooks)), but CLI users would see the warning.
4. **Raise the Node.js floor** in `engines` from `>=22.12` to the first 22.x release where `node:sqlite` loads without `--experimental-sqlite`: **22.13.0** (Node.js 22.13.0 release notes, "sqlite: unflag `node:sqlite`"; tested on 22.19.0). Re-check on each new Node LTS line, since the API is still marked experimental.
5. **Keep the current fallback.** Analysis never depends on storage. If `node:sqlite` fails to load (an older Node or a future API change), storage reports `unavailable` and every command still runs, as with `better-sqlite3` today (OQ-07).
6. **Keep the schema, migrations and file location unchanged.** The on-disk format is plain SQLite, so existing `reposense.db` files open without migration.

## Alternatives Considered

| Option | Pros | Cons |
|---|---|---|
| **`node:sqlite`** (proposed) | No native build or download; no runtime dependency; works inside a plugin with the user's own `node`; same file format. | Marked experimental, so the API may change between Node releases. Raises the Node floor. Prints a warning unless filtered. |
| Keep `better-sqlite3`; plugin calls a globally installed `reposense` | No storage change. | Two-step install (npm, then plugin), and the hook breaks if the global install is missing or tied to another Node version. Native-build problems remain for npm users. |
| Keep `better-sqlite3`; ship per-platform prebuilt binaries inside the plugin | No storage change; single install. | Binary must match the user's Node ABI, OS and CPU, which means many build artifacts that break on Node upgrades. Larger plugin. |
| SQLite compiled to WebAssembly (`sql.js` and similar) | Portable; no native build. | New runtime dependency; the whole database lives in memory and must be written back to disk, with no WAL or concurrent writers; slower. |
| JSON files instead of SQLite | No dependency at all. | Rewrite of storage, baseline queries and retention; concurrency handled by hand; contradicts DATA_MODEL. |

## Consequences

- **Dependencies:** runtime dependencies shrink to `commander`, `execa` and `zod`, and nothing needs a native build. `@types/better-sqlite3` is dropped. TECHNICAL_SPEC §4, DATA_MODEL, SECURITY §13 (dependency security) and the DECISIONS "Local database" row are updated in the implementing change.
- **CI:** the `windows-2022` pin that exists for native builds can be revisited.
- **Upgrade risk:** because the API is experimental, a Node upgrade could break storage. The storage tests run on every CI Node version and would catch it. The fallback keeps the CLI and hook working if it happens.
- **Plugin distribution:** the plugin in [CLAUDE_INTEGRATION.md §11](../CLAUDE_INTEGRATION.md#11-future-work) becomes possible: the hook runs `node "${CLAUDE_PLUGIN_ROOT}/dist/cli/index.js"` with no install step.
- **Scope of the code change:** `src/storage/db.ts` and `src/storage/store.ts`, the ESLint boundary rule, `package.json`, and the storage-related tests. No change to report schemas, CLI behavior or stored data.

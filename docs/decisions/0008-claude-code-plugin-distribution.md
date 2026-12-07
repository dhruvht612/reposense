# ADR-0008: Distribute the Claude Code integration as a plugin with a committed single-file bundle

- Status: **Accepted** (maintainer approval 2026-12-07)
- Date: 2026-12-07
- Deciders: RepoSense maintainers
- Related: [ADR-0004](0004-claude-code-first-integration.md) · [ADR-0007](0007-node-sqlite-instead-of-better-sqlite3.md) · [CLAUDE_INTEGRATION.md §11](../CLAUDE_INTEGRATION.md#11-plugin-distribution) · [SECURITY.md §12](../../SECURITY.md#12-hook-installation-security)
- Amends: ADR-0004 (adds a second way to install the same hook and skill). `reposense install claude` stays for npm users.

## Context

`reposense install claude` needs RepoSense installed from source or npm first, and then it edits `settings.json`. Claude Code plugins install a hook and a skill in one step from a marketplace, and they come out again cleanly through `/plugin`. The official docs ([plugins reference](https://code.claude.com/docs/en/plugins-reference), [plugin marketplaces](https://code.claude.com/docs/en/plugin-marketplaces), read 2026-12-07) say:

1. Installing copies the plugin directory into `~/.claude/plugins/cache/…`. **There is no build step.** Files outside the plugin directory are not copied.
2. If the plugin root has `package.json` and a lockfile, Claude Code runs a dependency install with `--ignore-scripts` (registry only, frozen lockfile, 60 s timeout). `--ignore-scripts` means a native module such as `better-sqlite3` never gets its binary, which ADR-0007 resolves.
3. Hooks get `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`, `CLAUDE_PROJECT_DIR` and `CLAUDE_PLUGIN_OPTION_<KEY>` for each `userConfig` option. Skill content has `${CLAUDE_PLUGIN_ROOT}` substituted inline.
4. Plugin skills are namespaced: `skills/reposense/SKILL.md` in plugin `reposense` is `/reposense:reposense`.
5. `claude plugin validate --strict` (Claude Code 2.1.337) warns that the claude.ai plugin directory refuses plugins with files in `bin/`, and asks for an icon and a `network.hosts` declaration.

## Decision

1. **Plugin directory `plugin/`, marketplace at the repository root.** `.claude-plugin/marketplace.json` lists one plugin with `"source": "./plugin"`. Users run `/plugin marketplace add dhruvht612/reposense`, then `/plugin install reposense@reposense`.
2. **One committed, bundled file.** `npm run build:plugin` uses the Vite we already have (dev dependency) to bundle `src/cli/index.ts` with `commander`, `execa` and `zod` into `plugin/dist/reposense.mjs`, and builds the dashboard into `plugin/web/`. Both are committed, because Claude Code does not build plugins. The bundle is not minified, so reviewers can read it. CI rebuilds on Linux and fails if the committed output differs.
3. **No `package.json` in `plugin/`.** Installation therefore never runs npm and never reaches the network. `plugin.json` declares `"network": { "hosts": [] }`.
4. **No `bin/`.** The hook runs `node "${CLAUDE_PLUGIN_ROOT}/dist/reposense.mjs" hook claude-session-start`, and the skill runs the same path. That keeps the plugin acceptable to the claude.ai plugin directory. It also avoids the shell-shim differences between Git Bash and PowerShell on Windows.
5. **Skill text has one source.** `src/integrations/claude/skill-template.ts` renders both skills. They differ only in the command prefix (`reposense` or `node "${CLAUDE_PLUGIN_ROOT}/dist/reposense.mjs"`) and the invocation (`/reposense` or `/reposense:reposense`). A test checks that the committed `plugin/skills/reposense/SKILL.md` matches.
6. **`userConfig`**: `enabled` (boolean), `budget_ms` (500–9,000, which stays under the hook's 10 s timeout) and `max_chars` (500–10,000, Claude Code's context limit). The hook reads them from `CLAUDE_PLUGIN_OPTION_*`, validates them, and ignores invalid values. Settings in RepoSense's own config file apply when an option is not set.
7. **The version is pinned and kept in sync.** `plugin.json` `version`, `package.json` `version` and `TOOL_VERSION` must be equal (a test checks this). With a pinned version, users update only when the version changes. Contributors who load the plugin from a local path (`--plugin-dir ./plugin` or a local marketplace) get the current files at every session start.
8. **No double hooks.** The bundle is built with `REPOSENSE_PLUGIN_BUNDLE=1`, and `install claude` refuses to run from it. Users moving from `install claude` to the plugin run `reposense uninstall claude` first (documented).
9. **Storage is shared.** The plugin uses the same RepoSense home (`~/.reposense`) as the npm CLI, not `CLAUDE_PLUGIN_DATA`, so sessions recorded by either one are visible to both.

## Alternatives Considered

| Option | Pros | Cons |
|---|---|---|
| **Committed single-file bundle** (chosen) | No install step, no network, works with any Node ≥ 22.13; easy to audit; same bytes on every OS. | A build artifact in Git (about 0.8 MB, plus about 0.3 MB of dashboard). It must be rebuilt with every source change, which CI enforces. |
| `plugin/` with `package.json` and lockfile; Claude Code installs dependencies | Smaller files in Git. | Needs the npm registry at install time, within a 60 s limit; the tsc output must still be committed. |
| Marketplace `npm` source pointing at the published package | No artifact in Git. | Blocked until the package is published (Phase 5, OQ-13). It is unclear whether dependencies are installed for this source type. |
| `bin/` launchers (`reposense` sh plus `reposense.cmd`) so the skill runs bare `reposense` | Skill text identical to the npm install. | Refused by the claude.ai plugin directory, and needs two launchers on Windows. |

## Consequences

- Contributors run `npm run build:plugin` after changing `src/` or `web/`, and commit the result. CONTRIBUTING.md says so, and CI catches it if they forget.
- The plugin hook needs `node` on `PATH` for the hook process. Claude Code users normally have it, but the docs do not guarantee it **[VERIFY on macOS/Linux]**.
- `CLAUDE_PLUGIN_OPTION_*` value formats for booleans and numbers are not documented. The hook accepts `false` and `0` as off **[VERIFY with a real `/plugin` configuration]**.
- The placeholder icon (`plugin/.claude-plugin/icon.png`) can become the directory listing icon only once, at the first submission. Replace it with the final artwork before submitting.

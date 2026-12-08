// Claude Code plugin package (ADR-0008; FR-050, FR-051, FR-052, FR-055; docs/CLAUDE_INTEGRATION.md §11).
// Checks the committed plugin files and runs the committed bundle the way Claude Code does.
// `claude plugin validate ./plugin --strict` is the authoritative manifest check; it is run by
// hand (the claude CLI is not available in CI) and recorded in CLAUDE_INTEGRATION.md.
import { execa } from 'execa';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOOL_VERSION } from '../../src/core/use-cases.js';
import { pluginOptions } from '../../src/integrations/claude/hook.js';
import { PLUGIN_SKILL } from '../../src/integrations/claude/skill-template.js';
import { assertFingerprintEqual, fingerprint } from '../helpers/fingerprint.js';
import { createRepo, type SyntheticRepo } from '../helpers/repo.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const PLUGIN = path.join(ROOT, 'plugin');
const BUNDLE = path.join(PLUGIN, 'dist', 'reposense.mjs');

const readJson = async (file: string): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;

describe('plugin files (ADR-0008)', () => {
  it('manifest version matches package.json and TOOL_VERSION', async () => {
    const manifest = await readJson(path.join(PLUGIN, '.claude-plugin', 'plugin.json'));
    const pkg = await readJson(path.join(ROOT, 'package.json'));
    expect(manifest.name).toBe('reposense');
    expect(manifest.version).toBe(pkg.version);
    expect(TOOL_VERSION).toBe(pkg.version);
    // Declares no network access: RepoSense is local-first (ADR-0003).
    expect(manifest.network).toEqual({ hosts: [] });
  });

  it('userConfig options match what the hook reads', async () => {
    const manifest = await readJson(path.join(PLUGIN, '.claude-plugin', 'plugin.json'));
    const config = manifest.userConfig as Record<
      string,
      { type: string; default: unknown; min?: number; max?: number }
    >;
    expect(Object.keys(config).sort()).toEqual(['budget_ms', 'enabled', 'max_chars']);
    expect(config.enabled).toMatchObject({ type: 'boolean', default: true });
    expect(config.budget_ms).toMatchObject({ type: 'number', default: 5000, min: 500, max: 9000 });
    expect(config.max_chars).toMatchObject({ type: 'number', default: 4000, min: 500, max: 10000 });
  });

  it('the marketplace lists the plugin directory', async () => {
    const marketplace = await readJson(path.join(ROOT, '.claude-plugin', 'marketplace.json'));
    const plugins = marketplace.plugins as Array<{ name: string; source: string }>;
    expect(plugins).toEqual([expect.objectContaining({ name: 'reposense', source: './plugin' })]);
    expect(existsSync(path.join(ROOT, 'plugin', '.claude-plugin', 'plugin.json'))).toBe(true);
  });

  it('FR-050: the SessionStart hook runs the bundle, with a timeout above the largest budget', async () => {
    const hooks = (await readJson(path.join(PLUGIN, 'hooks', 'hooks.json'))).hooks as Record<
      string,
      unknown
    >;
    expect(hooks).toEqual({
      SessionStart: [
        {
          hooks: [
            {
              type: 'command',
              command: 'node "${CLAUDE_PLUGIN_ROOT}/dist/reposense.mjs" hook claude-session-start',
              timeout: 10,
            },
          ],
        },
      ],
    });
    expect(existsSync(BUNDLE)).toBe(true);
  });

  it('FR-052: the plugin skill is the tested template, and only names real commands', async () => {
    const skill = await readFile(path.join(PLUGIN, 'skills', 'reposense', 'SKILL.md'), 'utf8');
    expect(skill).toBe(PLUGIN_SKILL);
    expect(skill).toMatch(
      /^---\nname: reposense\ndescription: .+\nallowed-tools: Bash\(node "\$\{CLAUDE_PLUGIN_ROOT\}\/dist\/reposense\.mjs" \*\)\n---\n/,
    );
    const commands = [...skill.matchAll(/reposense\.mjs" ([a-z-]+)/g)].map((m) => m[1]);
    expect(new Set(commands)).toEqual(
      new Set([
        'scan',
        'status',
        'branches',
        'compare',
        'history',
        'since-last-session',
        'dashboard',
      ]),
    );
  });

  it('ships the dashboard assets beside the bundle', () => {
    expect(existsSync(path.join(PLUGIN, 'web', 'index.html'))).toBe(true);
  });

  it('has no bin/ folder, which the plugin directory refuses', () => {
    expect(existsSync(path.join(PLUGIN, 'bin'))).toBe(false);
  });
});

describe('pluginOptions (userConfig through CLAUDE_PLUGIN_OPTION_*)', () => {
  it('defaults to enabled with no overrides', () => {
    expect(pluginOptions({})).toEqual({ enabled: true });
  });

  it('reads valid values and disables on false or 0', () => {
    expect(
      pluginOptions({
        CLAUDE_PLUGIN_OPTION_BUDGET_MS: '3000',
        CLAUDE_PLUGIN_OPTION_MAX_CHARS: '800',
      }),
    ).toEqual({
      enabled: true,
      budgetMs: 3000,
      maxChars: 800,
    });
    expect(pluginOptions({ CLAUDE_PLUGIN_OPTION_ENABLED: 'false' }).enabled).toBe(false);
    expect(pluginOptions({ CLAUDE_PLUGIN_OPTION_ENABLED: '0' }).enabled).toBe(false);
    expect(pluginOptions({ CLAUDE_PLUGIN_OPTION_ENABLED: 'true' }).enabled).toBe(true);
  });

  it('ignores out-of-range or malformed values with a debug note', () => {
    const debug: string[] = [];
    expect(
      pluginOptions(
        { CLAUDE_PLUGIN_OPTION_BUDGET_MS: '60000', CLAUDE_PLUGIN_OPTION_MAX_CHARS: 'lots' },
        debug,
      ),
    ).toEqual({ enabled: true });
    expect(debug).toHaveLength(2);
  });
});

describe('the committed bundle', () => {
  let repo: SyntheticRepo;
  let home: string;

  beforeAll(async () => {
    repo = await createRepo({ name: 'reposense-plugin' });
    await repo.commit('initial', { 'README.md': '# plugin\n' });
    await repo.write({ 'notes.txt': 'draft\n' });
    home = await mkdtemp(path.join(os.tmpdir(), 'reposense-plugin-home-'));
  }, 60_000);

  afterAll(async () => {
    await repo?.cleanup();
    await rm(home, { recursive: true, force: true });
  });

  const run = (args: string[], options: { input?: string; env?: Record<string, string> } = {}) =>
    execa(process.execPath, [BUNDLE, ...args], {
      cwd: repo.root,
      env: { ...repo.env, REPOSENSE_HOME: home, ...options.env },
      ...(options.input !== undefined ? { input: options.input } : {}),
      reject: false,
      timeout: 60_000,
    });

  const hookInput = JSON.stringify({
    session_id: 'plugin-1',
    cwd: '',
    hook_event_name: 'SessionStart',
    source: 'startup',
  });

  it('prints the version with a clean stderr', async () => {
    const result = await run(['--version']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe(TOOL_VERSION);
    expect(result.stderr).toBe('');
  });

  it('FR-051, FR-055: the hook returns context within max_chars, records the session, and stays read-only', async () => {
    const before = await fingerprint(repo.root);
    const result = await run(['hook', 'claude-session-start'], {
      input: hookInput.replace('"cwd":""', `"cwd":${JSON.stringify(repo.root)}`),
      env: { CLAUDE_PLUGIN_OPTION_MAX_CHARS: '600', CLAUDE_PLUGIN_OPTION_BUDGET_MS: '9000' },
    });
    assertFingerprintEqual(before, await fingerprint(repo.root));
    expect(result.exitCode).toBe(0);
    // node:sqlite's ExperimentalWarning must not leak (ADR-0007).
    expect(result.stderr).toBe('');
    const output = JSON.parse(result.stdout) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    expect(output.hookSpecificOutput.hookEventName).toBe('SessionStart');
    expect(output.hookSpecificOutput.additionalContext).toContain('<reposense-context');
    expect(output.hookSpecificOutput.additionalContext.length).toBeLessThanOrEqual(600);
    expect(existsSync(path.join(home, 'reposense.db'))).toBe(true);
  }, 90_000);

  it('the hook is silent when the enabled option is off', async () => {
    const result = await run(['hook', 'claude-session-start'], {
      input: hookInput.replace('"cwd":""', `"cwd":${JSON.stringify(repo.root)}`),
      env: { CLAUDE_PLUGIN_OPTION_ENABLED: 'false' },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('');
  });

  it('refuses `install claude`, since the plugin already provides the hook', async () => {
    const result = await run(['install', 'claude', '--dry-run']);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('running as a Claude Code plugin');
  });
});

// A wrapper Git that answers `git version` at once and sleeps before every other command. POSIX
// only: Windows cannot run a script as REPOSENSE_GIT_PATH without a shell.
describe.skipIf(process.platform === 'win32')('hook budget with slow Git (AC-027, FR-055)', () => {
  it('AC-027: exits 0 within budget + 500 ms and outputs a context marked incomplete', async () => {
    const repo = await createRepo({ name: 'reposense-slow-git' });
    try {
      await repo.commit('initial', { 'README.md': '# slow\n' });
      const realGit = (await execa('sh', ['-c', 'command -v git'])).stdout.trim();
      const slowGit = path.join(repo.baseDir, 'slow-git');
      await writeFile(
        slowGit,
        `#!/bin/sh\n[ "$1" = version ] || sleep 5\nexec "${realGit}" "$@"\n`,
        { mode: 0o755 },
      );
      const budgetMs = 1500;
      const started = Date.now();
      const result = await execa(process.execPath, [BUNDLE, 'hook', 'claude-session-start'], {
        cwd: repo.root,
        env: {
          ...repo.env,
          REPOSENSE_GIT_PATH: slowGit,
          CLAUDE_PLUGIN_OPTION_BUDGET_MS: String(budgetMs),
        },
        extendEnv: false,
        input: JSON.stringify({
          session_id: 'slow-1',
          cwd: repo.root,
          hook_event_name: 'SessionStart',
          source: 'startup',
        }),
        reject: false,
        timeout: 30_000,
      });
      const elapsed = Date.now() - started;
      expect(result.exitCode).toBe(0);
      expect(elapsed).toBeLessThan(budgetMs + 500);
      const context = (
        JSON.parse(result.stdout) as { hookSpecificOutput: { additionalContext: string } }
      ).hookSpecificOutput.additionalContext;
      expect(context).toContain('complete="false"');
      expect(context).toContain(`did not finish within ${budgetMs} ms`);
    } finally {
      await repo.cleanup();
    }
  }, 60_000);
});

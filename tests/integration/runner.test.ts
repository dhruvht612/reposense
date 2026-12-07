// Integration tests for the Git runner (TESTING.md §4.1 "Runner"). These use a real Git binary
// in a synthetic temporary repository and verify the allowlist and environment hardening.
import { realpath } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildGitEnv, GitRunner, parseGitVersion } from '../../src/git/runner.js';
import { createRepo, type SyntheticRepo } from '../helpers/repo.js';

describe('GitRunner (integration)', () => {
  let repo: SyntheticRepo;
  let runner: GitRunner;
  const invoked: string[][] = [];

  beforeAll(async () => {
    repo = await createRepo({ name: 'runner-fixture' });
    await repo.commit('initial', { 'README.md': '# runner fixture\n' });
    runner = await GitRunner.create({
      env: repo.env,
      timeoutMs: 20_000,
      onInvoke: (args) => invoked.push([...args]),
    });
  }, 30_000);

  afterAll(async () => {
    if (repo) await repo.cleanup();
  });

  it('rejects every non-allowlisted subcommand before spawning', async () => {
    const forbidden: string[][] = [
      ['commit', '-m', 'nope'],
      ['checkout', 'main'],
      ['reset', '--hard'],
      ['clean', '-fd'],
      ['push', 'origin', 'main'],
      ['pull'],
      ['fetch'],
      ['merge', 'main'],
      ['rebase', 'main'],
      ['stash'],
      ['branch', '-D', 'topic'],
      ['tag', 'v1'],
      ['remote', 'add', 'origin', 'https://example.invalid/repo.git'],
      ['worktree', 'add', 'elsewhere'],
      ['update-ref', 'refs/heads/topic', 'HEAD'],
    ];
    const before = invoked.length;
    for (const args of forbidden) {
      await expect(runner.run(repo.root, args)).rejects.toMatchObject({ code: 'E_GIT_FORBIDDEN' });
    }
    // Nothing reached execa.
    expect(invoked.length).toBe(before);
  });

  it('rejects write-shaped forms of otherwise allowlisted subcommands', async () => {
    const forbidden: string[][] = [
      ['config', 'core.pager', 'evil'],
      ['symbolic-ref', 'HEAD', 'refs/heads/rewritten'],
      ['diff', '--output=patch.diff'],
      ['diff', '--numstat'],
      ['log', '--format=%H'],
      ['show', '--format=%H', 'HEAD'],
      ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'],
      ['worktree', 'list', '--porcelain', 'extra'],
      ['cat-file', '-p', 'HEAD'],
      ['check-ref-format', '--branch', 'ok', 'extra'],
    ];
    for (const args of forbidden) {
      await expect(runner.run(repo.root, args)).rejects.toMatchObject({ code: 'E_GIT_FORBIDDEN' });
    }
  });

  it('accepts allowlisted read-only invocations and records them', async () => {
    const before = invoked.length;

    const status = await runner.run(repo.root, ['status', '--porcelain=v2', '-z', '--branch']);
    expect(status.exitCode).toBe(0);

    const top = await runner.text(repo.root, ['rev-parse', '--show-toplevel']);
    const topReal = await realpath(top.trim());
    const rootReal = await realpath(repo.root);
    if (process.platform === 'win32') {
      expect(topReal.toLowerCase()).toBe(rootReal.toLowerCase());
    } else {
      expect(topReal).toBe(rootReal);
    }

    const diff = await runner.run(repo.root, [
      'diff',
      '--numstat',
      '--no-ext-diff',
      '--no-textconv',
    ]);
    expect(diff.exitCode).toBe(0);

    expect(invoked.length).toBe(before + 3);
    expect(invoked.slice(before).map((args) => args[0])).toEqual(['status', 'rev-parse', 'diff']);
  });

  it('returns non-zero exits instead of throwing for allowlisted commands', async () => {
    const missing = await runner.run(repo.root, [
      'rev-parse',
      '--verify',
      '--quiet',
      '--end-of-options',
      'refs/heads/does-not-exist',
    ]);
    expect(missing.exitCode).not.toBe(0);
  });
});

describe('buildGitEnv', () => {
  it('removes repository-locating variables and forces safe values', () => {
    const env = buildGitEnv({
      GIT_DIR: 'C:/other/.git',
      git_work_tree: 'C:/other',
      GIT_INDEX_FILE: 'C:/other/index',
      GIT_OBJECT_DIRECTORY: 'C:/other/objects',
      GIT_NAMESPACE: 'ns',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.pager',
      GIT_CONFIG_VALUE_0: 'evil',
      GIT_CONFIG_GLOBAL: 'C:/cfg/gitconfig',
      PATH: 'C:/bin',
      KEEP_ME: 'yes',
    });

    expect(env.GIT_DIR).toBeUndefined();
    expect(env.git_work_tree).toBeUndefined();
    expect(env.GIT_INDEX_FILE).toBeUndefined();
    expect(env.GIT_OBJECT_DIRECTORY).toBeUndefined();
    expect(env.GIT_NAMESPACE).toBeUndefined();
    expect(env.GIT_CONFIG_COUNT).toBeUndefined();
    expect(env.GIT_CONFIG_KEY_0).toBeUndefined();
    expect(env.GIT_CONFIG_VALUE_0).toBeUndefined();

    expect(env.GIT_CONFIG_GLOBAL).toBe('C:/cfg/gitconfig');
    expect(env.PATH).toBe('C:/bin');
    expect(env.KEEP_ME).toBe('yes');
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(env.GIT_OPTIONAL_LOCKS).toBe('0');
    expect(env.GIT_PAGER).toBe('cat');
    expect(env.PAGER).toBe('cat');
    expect(env.GCM_INTERACTIVE).toBe('never');
    expect(env.LC_ALL).toBe('C');
  });

  it('skips undefined values', () => {
    const env = buildGitEnv({ PATH: 'C:/bin', DROP_ME: undefined });
    expect('DROP_ME' in env).toBe(false);
  });
});

describe('parseGitVersion', () => {
  it('parses Git version strings including platform suffixes', () => {
    expect(parseGitVersion('git version 2.43.0')).toEqual([2, 43, 0]);
    expect(parseGitVersion('git version 2.53.0.windows.1')).toEqual([2, 53, 0]);
  });

  it('returns null for unknown output', () => {
    expect(parseGitVersion('not git')).toBeNull();
  });
});

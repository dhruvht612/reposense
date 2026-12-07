// Integration tests for `scanRepository` against a real synthetic repository (S-01 in
// TESTING.md §5.2) plus the AC-032 read-only guard.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openRepository, scanRepository, type RepoContext } from '../../src/core/use-cases.js';
import { assertFingerprintEqual, fingerprint } from '../helpers/fingerprint.js';
import { createRepo, type SyntheticRepo } from '../helpers/repo.js';

describe('scanRepository (S-01 clean repository)', () => {
  let repo: SyntheticRepo;
  let ctx: RepoContext;

  beforeAll(async () => {
    repo = await createRepo({ name: 'reposense-s01' });
    await repo.commit('initial', {
      'README.md': '# demo\n',
      'src/index.ts': 'export const value = 1;\n',
    });
    await repo.commit('second', { 'src/index.ts': 'export const value = 2;\n' });
    await repo.commit('third', { 'docs/guide.md': '# guide\n' });
    await repo.addBareRemote('origin');
    await repo.push('origin', 'main', { setUpstream: true });
    await repo.remoteSetHead('origin', 'main');
    ctx = await openRepository({ cwd: repo.root, env: repo.env });
  }, 60_000);

  afterAll(async () => {
    if (repo) await repo.cleanup();
  });

  it('AC-002, AC-003: reports a clean, synchronized main repository', async () => {
    const report = await scanRepository(ctx);

    expect(report.command).toBe('scan');
    expect(report.schemaVersion).toBe('1.0');
    expect(report.complete).toBe(true);
    expect(report.scanErrors).toEqual([]);
    expect(report.repository.name).toBe('reposense-s01');

    expect(report.head).toMatchObject({
      branch: 'main',
      detached: false,
      unborn: false,
      upstream: {
        state: 'tracking',
        name: 'origin/main',
        ref: 'refs/remotes/origin/main',
        sync: { ahead: 0, behind: 0, status: 'synchronized' },
      },
    });

    expect(report.workingTree.clean).toBe(true);
    expect(report.workingTree.counts).toEqual({
      staged: 0,
      unstaged: 0,
      untracked: 0,
      conflicted: 0,
      deleted: 0,
      renamed: 0,
    });
    expect(report.workingTree.staged).toEqual([]);
    expect(report.workingTree.unstaged).toEqual([]);
    expect(report.workingTree.untracked).toEqual([]);
    expect(report.workingTree.conflicted).toEqual([]);

    expect(report.operation).toEqual({ state: 'none', detail: null });
    expect(report.defaultBranch).toEqual({
      name: 'main',
      localRef: 'refs/heads/main',
      comparisonRef: 'refs/remotes/origin/main',
      source: 'remote-head',
      confidence: 'high',
    });

    expect(report.remotes).toHaveLength(1);
    expect(report.remotes[0]?.name).toBe('origin');
    expect(report.remotes[0]?.url).toContain('origin.git');
    expect(report.remoteFreshness.basis).toBe('FETCH_HEAD');

    expect(report.branchesAnalyzed).toBe(1);
    expect(report.branchesSkipped).toBe(0);
    expect(report.branches).toHaveLength(1);
    expect(report.branches[0]).toMatchObject({
      name: 'main',
      ref: 'refs/heads/main',
      isCurrent: true,
      checkedOutIn: null,
      stale: false,
      mergedIntoDefault: true,
      base: {
        ref: 'refs/remotes/origin/main',
        sync: { ahead: 0, behind: 0, status: 'synchronized' },
      },
    });

    expect(report.recentCommits.map((commit) => commit.subject)).toEqual([
      'third',
      'second',
      'initial',
    ]);
    expect(report.recentCommits[0]?.stats).toMatchObject({ files: 1, insertions: 1, deletions: 0 });

    expect(report.changesAgainstDefault).toMatchObject({
      baseRef: 'refs/remotes/origin/main',
      files: [],
      totals: { files: 0, insertions: 0, deletions: 0 },
      truncated: false,
    });
    expect(report.changesAgainstDefault?.mergeBase).not.toBeNull();

    expect(report.findings.some((finding) => finding.code === 'WORKING_TREE_DIRTY')).toBe(false);
    expect(report.findings.every((finding) => finding.severity === 'info')).toBe(true);
  });

  it('AC-032: scan leaves the repository byte-for-byte unchanged', async () => {
    const before = await fingerprint(repo.root);
    const keys = [...before.entries.keys()];
    expect(before.entries.size).toBeGreaterThan(10);
    expect(keys.some((key) => key.endsWith('/.git/HEAD'))).toBe(true);
    expect(keys.some((key) => key.endsWith('/README.md'))).toBe(true);

    const report = await scanRepository(ctx);
    expect(report.complete).toBe(true);
    const after = await fingerprint(repo.root);
    assertFingerprintEqual(before, after);
  });

  it('AC-032: opening the repository for analysis is read-only', async () => {
    const before = await fingerprint(repo.root);
    expect(before.entries.size).toBeGreaterThan(10);
    await openRepository({ cwd: repo.root, env: repo.env });
    const after = await fingerprint(repo.root);
    assertFingerprintEqual(before, after);
  });
});

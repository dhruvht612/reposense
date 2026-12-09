// Core analyzer acceptance criteria against real Git (PRD §17: AC-001, AC-004 – AC-015; scenarios
// S-02 – S-16 in TESTING.md §5). Every analysis runs inside the read-only guard (AC-032).
import { realpathSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compareRefs,
  getBranches,
  getCommit,
  getStatus,
  getHistory,
  openRepository,
  scanRepository,
  type RepoContext,
} from '../../src/core/use-cases.js';
import type { ScanReport } from '../../src/schemas/report.js';
import { assertFingerprintEqual, fingerprint } from '../helpers/fingerprint.js';
import { createRepo, type SyntheticRepo } from '../helpers/repo.js';

const DAY = 86_400_000;
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function repoWith(
  name: string,
  options: Parameters<typeof createRepo>[0] = {},
): Promise<SyntheticRepo> {
  const repo = await createRepo({ name, ...options });
  cleanups.push(() => repo.cleanup());
  return repo;
}

async function open(
  repo: SyntheticRepo,
  cwd = repo.root,
  overrides: Parameters<typeof openRepository>[0]['overrides'] = undefined,
): Promise<RepoContext> {
  return openRepository({ cwd, env: repo.env, ...(overrides ? { overrides } : {}) });
}

/** Runs `fn` and asserts the repository is byte-for-byte unchanged (AC-032). */
async function readOnly<T>(repo: SyntheticRepo, fn: () => Promise<T>): Promise<T> {
  const before = await fingerprint(repo.root);
  const result = await fn();
  assertFingerprintEqual(before, await fingerprint(repo.root));
  return result;
}

const scan = (repo: SyntheticRepo, ctx: RepoContext): Promise<ScanReport> =>
  readOnly(repo, () => scanRepository(ctx));
const branch = (report: ScanReport, name: string) => report.branches.find((b) => b.name === name);
const codes = (report: { findings: Array<{ code: string }> }) => report.findings.map((f) => f.code);

describe('repository discovery', () => {
  it('AC-001: a nested subdirectory resolves to canonical absolute root, gitDir and commonDir', async () => {
    const repo = await repoWith('reposense-ac001');
    await repo.commit('initial', { 'src/deep/nested/file.ts': 'x\n' });
    const report = await scan(
      repo,
      await open(repo, path.join(repo.root, 'src', 'deep', 'nested')),
    );
    const root = realpathSync.native(repo.root);
    expect(report.repository.root.toLowerCase()).toBe(root.toLowerCase());
    expect(path.isAbsolute(report.repository.gitDir)).toBe(true);
    expect(report.repository.gitDir.toLowerCase()).toBe(path.join(root, '.git').toLowerCase());
    expect(report.repository.commonDir.toLowerCase()).toBe(path.join(root, '.git').toLowerCase());
  }, 60_000);

  it('AC-001 (S-16): a directory outside any repository fails with E_NOT_A_REPO', async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), 'reposense-outside-'));
    cleanups.push(() => rm(outside, { recursive: true, force: true }));
    const repo = await repoWith('reposense-ac001b');
    await expect(
      openRepository({
        cwd: outside,
        env: { ...repo.env, GIT_CEILING_DIRECTORIES: path.dirname(outside) },
      }),
    ).rejects.toMatchObject({
      code: 'E_NOT_A_REPO',
    });
  }, 60_000);
});

describe('working tree (S-02 – S-04)', () => {
  it('AC-004: counts staged, unstaged, untracked, deleted and renamed paths like git status', async () => {
    const repo = await repoWith('reposense-ac004');
    await repo.commit('initial', {
      'a.txt': 'a\n',
      'b.txt': 'b\n',
      'c.txt': 'c\n',
      'old.txt': 'old\n',
    });
    await repo.write({ 'a.txt': 'a staged\n', 'new.txt': 'new\n' });
    await repo.git('add', 'a.txt', 'new.txt');
    await repo.git('mv', 'old.txt', 'renamed.txt');
    await repo.write({
      'b.txt': 'b unstaged\n',
      'c.txt': null,
      'untracked-1.txt': '1\n',
      'untracked-2.txt': '2\n',
    });
    const report = await scan(repo, await open(repo));
    expect(report.workingTree.counts).toEqual({
      staged: 3,
      unstaged: 2,
      untracked: 2,
      conflicted: 0,
      deleted: 1,
      renamed: 1,
    });
    expect(report.workingTree.staged.map((f) => f.path).sort()).toEqual([
      'a.txt',
      'new.txt',
      'renamed.txt',
    ]);
    expect(report.workingTree.unstaged.map((f) => f.path).sort()).toEqual(['b.txt', 'c.txt']);
    expect(report.workingTree.untracked).toEqual(['untracked-1.txt', 'untracked-2.txt']);
    expect(report.workingTree.clean).toBe(false);
  }, 60_000);

  it('AC-004: file lists are truncated at workingTree.maxFiles while counts stay exact', async () => {
    const repo = await repoWith('reposense-ac004b');
    await repo.commit('initial', { 'keep.txt': 'k\n' });
    await repo.write(
      Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`u${i}.txt`, `${i}\n`])),
    );
    const report = await scan(repo, await open(repo, repo.root, { workingTree: { maxFiles: 2 } }));
    expect(report.workingTree.counts.untracked).toBe(5);
    expect(report.workingTree.untracked).toHaveLength(2);
    expect(report.workingTree.truncated).toBe(true);
  }, 60_000);
});

describe('operations in progress (S-12, S-13)', () => {
  async function conflicted(name: string) {
    const repo = await repoWith(name);
    await repo.commit('base', { 'f.txt': 'base\n' });
    await repo.checkoutNew('topic');
    await repo.commit('topic change', { 'f.txt': 'topic\n' });
    await repo.checkout('main');
    await repo.commit('main change', { 'f.txt': 'main\n' });
    return repo;
  }

  it('AC-005: a conflicted merge reports operation merge and lists conflicted paths', async () => {
    const repo = await conflicted('reposense-ac005-merge');
    expect((await repo.tryGit('merge', 'topic')).exitCode).not.toBe(0);
    const report = await scan(repo, await open(repo));
    expect(report.operation.state).toBe('merge');
    expect(report.workingTree.conflicted).toEqual(['f.txt']);
    expect(codes(report)).toEqual(
      expect.arrayContaining(['OPERATION_IN_PROGRESS', 'MERGE_CONFLICTS']),
    );
  }, 60_000);

  it('AC-005: rebase, cherry-pick and revert are each detected', async () => {
    const rebase = await conflicted('reposense-ac005-rebase');
    await rebase.checkout('topic');
    expect((await rebase.tryGit('rebase', 'main')).exitCode).not.toBe(0);
    expect((await scan(rebase, await open(rebase))).operation.state).toBe('rebase');

    const pick = await conflicted('reposense-ac005-pick');
    expect((await pick.tryGit('cherry-pick', 'topic')).exitCode).not.toBe(0);
    expect((await scan(pick, await open(pick))).operation.state).toBe('cherry-pick');

    const revert = await repoWith('reposense-ac005-revert');
    await revert.commit('one', { 'f.txt': 'one\n' });
    const two = await revert.commit('two', { 'f.txt': 'two\n' });
    await revert.commit('three', { 'f.txt': 'three\n' });
    expect((await revert.tryGit('revert', '--no-edit', two)).exitCode).not.toBe(0);
    expect((await scan(revert, await open(revert))).operation.state).toBe('revert');
  }, 120_000);

  it('AC-005: bisect is detected', async () => {
    const repo = await repoWith('reposense-ac005-bisect');
    const first = await repo.commit('one', { 'f.txt': '1\n' });
    await repo.commit('two', { 'f.txt': '2\n' });
    await repo.commit('three', { 'f.txt': '3\n' });
    await repo.git('bisect', 'start', 'HEAD', first);
    expect((await scan(repo, await open(repo))).operation.state).toBe('bisect');
  }, 60_000);
});

describe('worktrees (S-14)', () => {
  it('AC-006: lists worktrees and marks a branch checked out in another worktree', async () => {
    const repo = await repoWith('reposense-ac006');
    await repo.commit('initial', { 'f.txt': 'f\n' });
    await repo.git('branch', 'feature');
    const other = path.join(path.dirname(repo.root), 'reposense-ac006-wt');
    await repo.git('worktree', 'add', other, 'feature');
    const report = await scan(repo, await open(repo));
    expect(report.worktrees).toHaveLength(2);
    expect(report.worktrees.find((w) => !w.isCurrent)?.branch).toBe('feature');
    const feature = branch(report, 'feature');
    expect(feature?.checkedOutIn?.toLowerCase()).toBe(realpathSync.native(other).toLowerCase());
    expect(codes(report)).toContain('BRANCH_CHECKED_OUT_ELSEWHERE');
  }, 60_000);
});

describe('remotes', () => {
  it('AC-007: strips credentials from remote URLs; no FETCH_HEAD means unknown freshness', async () => {
    const repo = await repoWith('reposense-ac007');
    await repo.commit('initial', { 'f.txt': 'f\n' });
    await repo.git('remote', 'add', 'origin', 'https://user:token@example.invalid/repo.git');
    const report = await scan(repo, await open(repo));
    expect(report.remotes).toEqual([{ name: 'origin', url: 'https://example.invalid/repo.git' }]);
    expect(JSON.stringify(report)).not.toContain('token');
    expect(report.remoteFreshness).toMatchObject({ lastFetchAt: null, state: 'unknown' });
  }, 60_000);
});

describe('branch synchronization (S-05 – S-10)', () => {
  it('AC-008: ahead, behind, diverged and synchronized against the default branch', async () => {
    const repo = await repoWith('reposense-ac008');
    await repo.commit('base', { 'f.txt': 'base\n' });
    await repo.git('branch', 'same');
    await repo.git('branch', 'behind');
    await repo.git('branch', 'diverged');
    await repo.checkoutNew('ahead');
    await repo.commit('ahead 1', { 'a.txt': '1\n' });
    await repo.checkout('main');
    await repo.commit('main 1', { 'm.txt': '1\n' });
    await repo.git('branch', '-f', 'same', 'main');
    await repo.checkout('diverged');
    await repo.commit('diverged 1', { 'd.txt': '1\n' });
    await repo.checkout('main');
    await repo.git('branch', '-f', 'ahead', 'ahead');
    // ahead was cut before "main 1", so rebuild it on top of main to be strictly ahead.
    await repo.checkout('ahead');
    await repo.git('rebase', '--quiet', 'main');
    await repo.checkout('main');

    const report = await scan(repo, await open(repo));
    const sync = (name: string) => branch(report, name)?.base?.sync;
    for (const name of ['ahead', 'behind', 'diverged', 'same']) {
      const counts = (
        await repo.gitText(
          'rev-list',
          '--left-right',
          '--count',
          `refs/heads/${name}...refs/heads/main`,
        )
      )
        .split(/\s+/)
        .map(Number);
      expect(sync(name)).toMatchObject({ ahead: counts[0], behind: counts[1] });
    }
    expect(sync('ahead')?.status).toBe('ahead');
    expect(sync('behind')?.status).toBe('behind');
    expect(sync('diverged')?.status).toBe('diverged');
    expect(sync('same')?.status).toBe('synchronized');
  }, 90_000);

  it('AC-009: stale after more than staleDays (31 days stale, 29 days not), configurable', async () => {
    const repo = await repoWith('reposense-ac009');
    const now = Date.now();
    await repo.commit('base', { 'f.txt': 'base\n' }, { date: new Date(now - 40 * DAY) });
    await repo.checkoutNew('old');
    await repo.commit('old', { 'o.txt': 'o\n' }, { date: new Date(now - 31 * DAY) });
    await repo.checkout('main');
    await repo.checkoutNew('recent');
    await repo.commit('recent', { 'r.txt': 'r\n' }, { date: new Date(now - 29 * DAY) });
    await repo.checkout('main');
    await repo.commit('main now', { 'm.txt': 'm\n' }, { date: new Date(now) });
    const report = await scan(repo, await open(repo));
    expect(branch(report, 'old')?.stale).toBe(true);
    expect(branch(report, 'recent')?.stale).toBe(false);
    const strict = await scan(repo, await open(repo, repo.root, { branches: { staleDays: 10 } }));
    expect(branch(strict, 'recent')?.stale).toBe(true);
  }, 60_000);

  it('AC-010: no upstream is "none"; a pruned upstream is "gone" with UPSTREAM_GONE', async () => {
    const repo = await repoWith('reposense-ac010');
    await repo.commit('base', { 'f.txt': 'base\n' });
    await repo.addBareRemote('origin');
    await repo.push('origin', 'main', { setUpstream: true });
    await repo.git('branch', 'local-only');
    await repo.checkoutNew('feature');
    await repo.commit('feature', { 'x.txt': 'x\n' });
    await repo.push('origin', 'feature', { setUpstream: true });
    await repo.git('push', 'origin', '--delete', 'feature');
    await repo.fetch('origin', { prune: true });
    const report = await scan(repo, await open(repo));
    expect(branch(report, 'local-only')?.upstream.state).toBe('none');
    expect(branch(report, 'feature')?.upstream.state).toBe('gone');
    expect(codes(report)).toContain('UPSTREAM_GONE');
  }, 90_000);

  it('AC-012: a contained branch is merged; a squash-merged branch is not', async () => {
    const repo = await repoWith('reposense-ac012');
    await repo.commit('base', { 'f.txt': 'base\n' });
    await repo.checkoutNew('contained');
    await repo.commit('contained', { 'c.txt': 'c\n' });
    await repo.checkout('main');
    await repo.git('merge', '--no-ff', '--no-edit', 'contained');
    await repo.checkoutNew('squashed');
    await repo.commit('squashed', { 's.txt': 's\n' });
    await repo.checkout('main');
    await repo.git('merge', '--squash', 'squashed');
    await repo.git('commit', '-m', 'squash');
    const report = await scan(repo, await open(repo));
    expect(branch(report, 'contained')?.mergedIntoDefault).toBe(true);
    expect(branch(report, 'squashed')?.mergedIntoDefault).toBe(false);
  }, 60_000);

  it('AC-013: an orphan branch is unrelated to the default branch', async () => {
    const repo = await repoWith('reposense-ac013');
    await repo.commit('base', { 'f.txt': 'base\n' });
    await repo.git('checkout', '--orphan', 'orphan');
    await repo.commit('orphan root', { 'o.txt': 'o\n' });
    await repo.checkout('main');
    const report = await scan(repo, await open(repo));
    expect(branch(report, 'orphan')?.base?.sync?.status).toBe('unrelated');
    expect(codes(report)).toContain('BRANCH_UNRELATED');
  }, 60_000);

  it('AC-014: with 120 branches and limit 50, analyzes 50, skips 70, keeps current and default', async () => {
    const repo = await repoWith('reposense-ac014');
    await repo.commit('base', { 'f.txt': 'base\n' });
    for (let i = 0; i < 119; i += 1) await repo.git('branch', `b${String(i).padStart(3, '0')}`);
    await repo.checkout('b000');
    const report = await scan(repo, await open(repo));
    expect(report.branchesAnalyzed).toBe(50);
    expect(report.branchesSkipped).toBe(70);
    expect(report.branches.map((b) => b.name)).toEqual(expect.arrayContaining(['main', 'b000']));
    expect(codes(report)).toContain('BRANCHES_TRUNCATED');
  }, 120_000);
});

describe('compare and history', () => {
  it('AC-011: compare reports ahead/behind, merge base, unique commits and files like git diff', async () => {
    const repo = await repoWith('reposense-ac011');
    const base = await repo.commit('base', { 'f.txt': 'base\n' });
    await repo.checkoutNew('topic');
    await repo.commit('topic 1', { 't1.txt': '1\n' });
    await repo.commit('topic 2', { 't2.txt': '2\n', 'f.txt': 'changed\n' });
    await repo.checkout('main');
    await repo.commit('main 1', { 'm.txt': '1\n' });
    await repo.checkout('topic');
    const ctx = await open(repo);
    const cmp = await readOnly(repo, () => compareRefs(ctx, 'main', 'HEAD', { maxCommits: 1 }));
    expect(cmp.comparison.sync).toMatchObject({ ahead: 2, behind: 1, status: 'diverged' });
    expect(cmp.comparison.mergeBase).toBe(base);
    expect(cmp.comparison.headOnlyCommits).toMatchObject({ total: 2, truncated: true });
    expect(cmp.comparison.headOnlyCommits.items).toHaveLength(1);
    expect(cmp.comparison.baseOnlyCommits.total).toBe(1);
    const expected = (await repo.gitText('diff', '--name-only', 'main...HEAD'))
      .split('\n')
      .filter(Boolean)
      .sort();
    expect(cmp.comparison.files.map((f) => f.path).sort()).toEqual(expected);
    await expect(compareRefs(ctx, 'no-such-ref')).rejects.toMatchObject({
      code: 'E_REF_NOT_FOUND',
    });
  }, 60_000);

  it('AC-013: compare against an orphan has no merge base', async () => {
    const repo = await repoWith('reposense-ac013b');
    await repo.commit('base', { 'f.txt': 'base\n' });
    await repo.git('checkout', '--orphan', 'orphan');
    await repo.commit('orphan root', { 'o.txt': 'o\n' });
    await repo.checkout('main');
    const ctx = await open(repo);
    const cmp = await readOnly(repo, () => compareRefs(ctx, 'main', 'orphan'));
    expect(cmp.comparison.mergeBase).toBeNull();
    expect(cmp.comparison.sync.status).toBe('unrelated');
  }, 60_000);

  it('AC-015: history --since lists commits in the window, newest first, capped, deduplicated with --all', async () => {
    const repo = await repoWith('reposense-ac015');
    const now = Date.now();
    await repo.commit('old', { 'f.txt': '0\n' }, { date: new Date(now - 10 * DAY) });
    await repo.commit('recent 1', { 'f.txt': '1\n' }, { date: new Date(now - 3 * DAY) });
    await repo.commit('recent 2', { 'f.txt': '2\n' }, { date: new Date(now - 2 * DAY) });
    await repo.git('branch', 'copy');
    await repo.commit('recent 3', { 'f.txt': '3\n' }, { date: new Date(now - 1 * DAY) });
    const ctx = await open(repo);
    const since = new Date(now - 7 * DAY);
    const h = await readOnly(repo, () => getHistory(ctx, { since }));
    expect(h.history.commits.map((c) => c.subject)).toEqual(['recent 3', 'recent 2', 'recent 1']);
    const capped = await getHistory(ctx, { since, maxCount: 2 });
    expect(capped.history.commits).toHaveLength(2);
    expect(capped.history.truncated).toBe(true);
    const all = await getHistory(ctx, { since, all: true });
    expect(all.history.commits.map((c) => c.subject)).toEqual(['recent 3', 'recent 2', 'recent 1']);
  }, 60_000);
});

describe('status, branches and commit use cases', () => {
  it('status reports the working tree and operation; branches sorts by name, recent and behind; --remote lists remote-only branches', async () => {
    const repo = await repoWith('reposense-usecases');
    const base = await repo.commit('base', { 'f.txt': 'base\n' });
    await repo.git('branch', 'alpha');
    await repo.commit('main 1', { 'm.txt': '1\n' });
    await repo.checkoutNew('zeta');
    await repo.commit('zeta 1', { 'z.txt': '1\n' });
    await repo.checkout('main');
    await repo.addBareRemote('origin');
    await repo.push('origin', 'main', { setUpstream: true });
    await repo.push('origin', 'zeta');
    await repo.git('push', 'origin', `${base}:refs/heads/remote-only`);
    await repo.fetch('origin');
    await repo.write({ 'f.txt': 'dirty\n' });
    const ctx = await open(repo);

    const status = await readOnly(repo, () => getStatus(ctx));
    expect(status.workingTree.counts.unstaged).toBe(1);
    expect(status.operation.state).toBe('none');
    expect(status.remoteFreshness.state).toBe('fresh');

    const names = async (sort: 'name' | 'recent' | 'behind') =>
      (await getBranches(ctx, { sort })).branches.map((b) => b.name);
    expect(await names('name')).toEqual(['alpha', 'main', 'zeta']);
    expect((await names('recent'))[0]).toBe('zeta');
    expect((await names('behind'))[0]).toBe('alpha');
    const withRemote = await readOnly(repo, () => getBranches(ctx, { remote: true }));
    expect(withRemote.remoteOnlyBranches?.map((b) => b.name)).toEqual(['origin/remote-only']);

    const commit = await getCommit(ctx, base);
    expect(commit.commit).toMatchObject({ oid: base, subject: 'base' });
    await expect(getCommit(ctx, 'f'.repeat(40))).rejects.toMatchObject({ code: 'E_REF_NOT_FOUND' });
  }, 90_000);
});

describe('Git version support (AC-035, NFR-005)', () => {
  it('AC-035: base ahead/behind counts are identical with and without the Git 2.41 ahead-behind capability', async () => {
    const repo = await repoWith('reposense-ac035');
    await repo.commit('base', { 'f.txt': 'base\n' });
    await repo.git('branch', 'behind');
    await repo.checkoutNew('diverged');
    await repo.commit('d', { 'd.txt': 'd\n' });
    await repo.checkout('main');
    await repo.commit('m1', { 'm.txt': '1\n' });
    await repo.commit('m2', { 'm.txt': '2\n' });
    const ctx = await open(repo);
    const sync = (r: ScanReport) => r.branches.map((b) => [b.name, b.base?.sync]);
    const native = await scan(repo, ctx);
    // Simulate Git 2.30-2.40, which lacks `for-each-ref %(ahead-behind:...)`.
    Object.assign(ctx.repo.git, {
      capabilities: { ...ctx.repo.git.capabilities, aheadBehind: false },
    });
    const fallback = await scan(repo, ctx);
    expect(sync(fallback)).toEqual(sync(native));
    expect(sync(native)).toContainEqual(['diverged', { ahead: 1, behind: 2, status: 'diverged' }]);
  }, 60_000);

  it.skipIf(process.platform === 'win32')(
    'AC-035: Git older than 2.30 fails with E_GIT_UNSUPPORTED (exit 4) naming the version',
    async () => {
      const repo = await repoWith('reposense-ac035-old');
      const fake = path.join(repo.baseDir, 'old-git');
      await writeFile(fake, '#!/bin/sh\necho "git version 2.29.2"\n', { mode: 0o755 });
      const error = await openRepository({
        cwd: repo.root,
        env: { ...repo.env, REPOSENSE_GIT_PATH: fake },
      }).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'E_GIT_UNSUPPORTED', exitCode: 4 });
      expect(String((error as Error).message)).toContain('2.29.2');
    },
    60_000,
  );
});

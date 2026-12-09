// Session comparison against real Git (FR-032, FR-033, FR-034, FR-035; SESSION_TRACKING.md §6, §8;
// TESTING.md §5 scenario S-17).
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAncestor } from '../../src/analyzers/history.js';
import { getSinceLastSession, openRepository, scanRepository, type RepoContext } from '../../src/core/use-cases.js';
import type { SessionReport } from '../../src/schemas/report.js';
import { recordScan } from '../../src/session/record.js';
import { openDatabase } from '../../src/storage/db.js';
import { assertFingerprintEqual, fingerprint } from '../helpers/fingerprint.js';
import { createRepo, type SyntheticRepo } from '../helpers/repo.js';

let repo: SyntheticRepo;
let home: string;
let ctx: RepoContext;
let report: SessionReport;
let m0: string;

beforeAll(async () => {
  repo = await createRepo({ name: 'reposense-s17' });
  home = await mkdtemp(path.join(os.tmpdir(), 'reposense-s17-home-'));
  m0 = await repo.commit('M0', { 'README.md': '# s17\n' });
  // Baseline: c at main; d and e each one commit ahead of main.
  await repo.git('branch', 'c');
  await repo.checkoutNew('d');
  await repo.commit('D1', { 'd.txt': 'd1\n' });
  await repo.checkout('main');
  await repo.checkoutNew('e');
  await repo.commit('E1', { 'e.txt': 'e1\n' });
  await repo.checkout('main');

  ctx = await openRepository({ cwd: repo.root, env: { ...repo.env, REPOSENSE_HOME: home } });
  const baseline = await recordScan({
    report: await scanRepository(ctx),
    repo: ctx.repo,
    config: ctx.config,
    home,
    trigger: 'cli-scan',
    sessionSource: 'cli',
  });
  expect(baseline.scanId).toBeDefined();

  // S-17 changes: merge e into main (fast-forward) and add one more commit, so main gains 2;
  // create b; delete c; force-rewrite d.
  await repo.git('merge', '--ff-only', 'e');
  await repo.commit('M2', { 'm2.txt': 'm2\n' });
  await repo.git('branch', 'b');
  await repo.git('branch', '-D', 'c');
  await repo.checkout('d');
  await repo.git('reset', '--hard', m0);
  await repo.commit('D1 rewritten', { 'd.txt': 'd1 again\n' });
  await repo.checkout('main');

  ctx = await openRepository({ cwd: repo.root, env: { ...repo.env, REPOSENSE_HOME: home } });
  const before = await fingerprint(repo.root);
  report = await getSinceLastSession(ctx);
  assertFingerprintEqual(before, await fingerprint(repo.root));
}, 120_000);

afterAll(async () => {
  await repo?.cleanup();
  await rm(home, { recursive: true, force: true });
});

describe('since-last-session (S-17)', () => {
  it('AC-018: main advanced by 2, b added, c deleted, d rewritten, e newly merged', () => {
    const s = report.session;
    expect(s?.status).toBe('compared');
    const heads = (refs: Array<{ ref: string }> | undefined) => (refs ?? []).map((r) => r.ref).filter((r) => r.startsWith('refs/heads/'));
    expect(s?.refs?.advanced.filter((r) => r.ref.startsWith('refs/heads/'))).toEqual([
      expect.objectContaining({ ref: 'refs/heads/main', newCommits: 2 }),
    ]);
    expect(heads(s?.refs?.added)).toEqual(['refs/heads/b']);
    expect(heads(s?.refs?.deleted)).toEqual(['refs/heads/c']);
    expect(heads(s?.refs?.rewritten)).toEqual(['refs/heads/d']);
    expect(s?.newlyMerged).toEqual(['refs/heads/e']);
    expect(s?.summary?.newlyMerged).toEqual(['refs/heads/e']);
  });

  it('FR-032: a rewritten branch raises a HISTORY_REWRITTEN warning naming it', () => {
    const rewritten = report.findings.filter((f) => f.code === 'HISTORY_REWRITTEN');
    expect(rewritten).toEqual([
      expect.objectContaining({ severity: 'warning', subject: { type: 'branch', name: 'd' } }),
    ]);
  });

  it('FR-033: a deleted branch already contained in main is marked merged, and main progress is counted', () => {
    expect(report.session?.refs?.deleted).toEqual([expect.objectContaining({ ref: 'refs/heads/c', merged: true })]);
    expect(report.session?.defaultBranchAdvancedBy).toBe(2);
  });

  it('the conservative "ancestry could not be verified" note is gone when Git answers', () => {
    expect(report.session?.notes ?? []).not.toContain(expect.stringContaining('could not be verified'));
  });
});

describe('isAncestor (FR-034)', () => {
  it('distinguishes ancestor, non-ancestor and a missing commit', async () => {
    const main = await repo.head();
    const d = (await repo.gitText('rev-parse', 'refs/heads/d'));
    expect(await isAncestor(ctx.repo, m0, main)).toBe(true);
    expect(await isAncestor(ctx.repo, d, main)).toBe(false);
    expect(await isAncestor(ctx.repo, 'f'.repeat(40), main)).toBeNull();
    // Not an OID: rejected before reaching Git.
    expect(await isAncestor(ctx.repo, '--output=x', main)).toBeNull();
  });
});

describe('retention (AC-020, FR-035)', () => {
  const count = async (sql: string): Promise<number> => {
    const store = await openDatabase({ home });
    try {
      return (store.db.prepare(sql).get() as { n: number }).n;
    } finally {
      store.close();
    }
  };
  const scanWith = async (maxScansPerWorktree: number, externalSessionId?: string) =>
    recordScan({
      report: await scanRepository(ctx),
      repo: ctx.repo,
      config: { ...ctx.config, storage: { ...ctx.config.storage, maxScansPerWorktree } },
      home,
      trigger: externalSessionId ? 'claude-startup' : 'cli-scan',
      sessionSource: externalSessionId ? 'claude' : 'cli',
      ...(externalSessionId ? { externalSessionId } : {}),
    });

  it('keeps at most maxScansPerWorktree scans and drops sessions left without scans', async () => {
    for (let i = 0; i < 4; i += 1) expect((await scanWith(2)).scanId).toBeDefined();
    expect(await count('SELECT COUNT(*) AS n FROM scans')).toBe(2);
    expect(await count('SELECT COUNT(*) AS n FROM sessions WHERE id NOT IN (SELECT session_id FROM scans)')).toBe(0);
  }, 120_000);

  it('never deletes the baseline of the current comparison, even past the cap', async () => {
    const result = await scanWith(1);
    // The new scan and the baseline it was compared with both survive a cap of 1.
    expect(await count('SELECT COUNT(*) AS n FROM scans')).toBe(2);
    expect(result.session.status).toBe('compared');
  }, 60_000);

  it("keeps the newest scan of a recent Claude session so it can resume against it", async () => {
    await scanWith(1, 'claude-session-1');
    for (let i = 0; i < 3; i += 1) await scanWith(1);
    expect(await count("SELECT COUNT(*) AS n FROM scans s JOIN sessions se ON se.id = s.session_id WHERE se.external_id = 'claude-session-1'")).toBe(1);
  }, 120_000);
});

describe('unreachable baseline commit (AC-019, FR-034)', () => {
  it('reports the ref as rewritten with newCommits null and a note', async () => {
    const r = await createRepo({ name: 'reposense-gc' });
    const h = await mkdtemp(path.join(os.tmpdir(), 'reposense-gc-home-'));
    try {
      const a = await r.commit('A', { 'a.txt': 'a\n' });
      await r.checkoutNew('x');
      await r.commit('X1', { 'x.txt': 'x1\n' });
      await r.checkout('main');
      const env = { ...r.env, REPOSENSE_HOME: h };
      let c = await openRepository({ cwd: r.root, env });
      await recordScan({ report: await scanRepository(c), repo: c.repo, config: c.config, home: h, trigger: 'cli-scan', sessionSource: 'cli' });

      // Rewrite x and garbage-collect the old tip so the baseline commit no longer exists.
      await r.git('branch', '-f', 'x', a);
      await r.checkout('x');
      await r.commit('X2', { 'x.txt': 'x2\n' });
      await r.checkout('main');
      await r.git('reflog', 'expire', '--expire=now', '--all');
      await r.git('gc', '--prune=now', '--quiet');

      c = await openRepository({ cwd: r.root, env });
      const s = (await getSinceLastSession(c)).session;
      expect(s?.refs?.rewritten).toEqual([expect.objectContaining({ ref: 'refs/heads/x', newCommits: null })]);
      expect(s?.notes?.some((n) => n.includes('no longer available'))).toBe(true);
    } finally {
      await r.cleanup();
      await rm(h, { recursive: true, force: true });
    }
  }, 120_000);
});

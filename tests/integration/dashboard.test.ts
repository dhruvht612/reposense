// Dashboard server and API acceptance criteria (PRD §17: AC-045 – AC-055; SECURITY.md §13).
// Starts the shipped CLI (plugin/dist/reposense.mjs) so the static assets in plugin/web are served
// exactly as users get them.
import { execa } from 'execa';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { request } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertFingerprintEqual, fingerprint } from '../helpers/fingerprint.js';
import { createRepo, type SyntheticRepo } from '../helpers/repo.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BUNDLE = path.join(ROOT, 'plugin', 'dist', 'reposense.mjs');

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

let repo: SyntheticRepo;
let home: string;
let child: ReturnType<typeof spawnDashboard>;
let port: number;
let token: string;
let repoId: string;
let printedUrl: string;

function call(
  method: string,
  pathAndQuery: string,
  options: { headers?: Record<string, string>; body?: unknown; auth?: boolean } = {},
): Promise<Reply> {
  const body = options.body === undefined ? undefined : JSON.stringify(options.body);
  const headers: Record<string, string> = {
    Host: `127.0.0.1:${port}`,
    ...(options.auth === false ? {} : { Authorization: `Bearer ${token}` }),
    ...(body ? { 'Content-Type': 'application/json' } : {}),
    ...options.headers,
  };
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path: pathAndQuery, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const api = async <T>(pathAndQuery: string, method = 'GET', body?: unknown): Promise<T> => {
  const r = await call(method, pathAndQuery, body === undefined ? {} : { body });
  expect(r.status, `${method} ${pathAndQuery}: ${r.body}`).toBe(200);
  return JSON.parse(r.body) as T;
};

const spawnDashboard = (cwd: string, env: Record<string, string>) =>
  execa(process.execPath, [BUNDLE, 'dashboard', '--port', '0'], {
    cwd,
    env,
    extendEnv: false,
    reject: false,
  });

const cli = (args: string[]) =>
  execa(process.execPath, [BUNDLE, ...args], {
    cwd: repo.root,
    env: { ...repo.env, REPOSENSE_HOME: home },
    extendEnv: false,
    reject: false,
    timeout: 60_000,
  });

beforeAll(async () => {
  repo = await createRepo({ name: 'reposense-dashboard' });
  await repo.commit('base', { 'f.txt': 'base\n' });
  await repo.git('branch', 'behind');
  await repo.commit('main 1', { 'm.txt': '1\n' });
  await repo.checkoutNew('feature');
  await repo.commit('feature 1', { 'a.txt': 'a\n' });
  await repo.checkout('main');
  await repo.write({ 'f.txt': 'dirty\n', 'new.txt': 'n\n' });
  home = await mkdtemp(path.join(os.tmpdir(), 'reposense-dashboard-home-'));

  child = spawnDashboard(repo.root, { ...repo.env, REPOSENSE_HOME: home });
  printedUrl = await new Promise<string>((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`dashboard did not start: ${out}`)), 30_000);
    child.stdout?.on('data', (d: Buffer) => {
      out += d.toString('utf8');
      const m = /(http:\/\/\S+)/.exec(out);
      if (m?.[1]) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
  });
  const parsed = /^http:\/\/127\.0\.0\.1:(\d+)\/#token=([0-9a-f]+)$/.exec(printedUrl);
  port = Number(parsed?.[1]);
  token = parsed?.[2] ?? '';
  repoId = (await api<Array<{ id: string }>>('/api/repositories'))[0]?.id ?? '';
}, 60_000);

afterAll(async () => {
  child?.kill();
  await child?.catch(() => undefined);
  await repo?.cleanup();
  await rm(home, { recursive: true, force: true });
});

describe('dashboard security', () => {
  it('AC-045: listens on 127.0.0.1, prints a tokenized URL and serves the page there', async () => {
    expect(printedUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#token=[0-9a-f]{64}$/);
    const page = await call('GET', '/', { auth: false });
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toMatch(/text\/html/);
    // Not reachable through another interface name: the server only binds loopback.
    await expect(
      new Promise((resolve, reject) => {
        const req = request(
          { host: os.hostname(), port, path: '/', family: 4, timeout: 3000 },
          resolve,
        );
        req.on('error', reject);
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.end();
      }).then(
        () => 'connected',
        () => 'refused',
      ),
    ).resolves.toSatisfy(
      (v: string) => v === 'refused' || os.hostname().toLowerCase() === 'localhost',
    );
  });

  it('AC-045: outside a repository the dashboard command exits 3', async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), 'reposense-dashboard-out-'));
    try {
      const r = await execa(process.execPath, [BUNDLE, 'dashboard', '--port', '0'], {
        cwd: outside,
        env: { ...repo.env, REPOSENSE_HOME: home, GIT_CEILING_DIRECTORIES: path.dirname(outside) },
        extendEnv: false,
        reject: false,
        timeout: 30_000,
      });
      expect(r.exitCode).toBe(3);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  }, 60_000);

  it('AC-046: API requests without the token or with a wrong one get 401 and no data; static assets hold no repository data', async () => {
    for (const headers of [
      {},
      { Authorization: 'Bearer wrong' },
      { Authorization: `Bearer ${token}x` },
    ]) {
      const r = await call('GET', `/api/scan?repo=${repoId}`, { auth: false, headers });
      expect(r.status).toBe(401);
      expect(r.body).not.toContain('reposense-dashboard');
    }
    const assets = path.join(ROOT, 'plugin', 'web');
    const files = (await readdir(assets, { recursive: true, withFileTypes: true })).filter((e) =>
      e.isFile(),
    );
    for (const f of files) {
      const text = await readFile(path.join(f.parentPath, f.name), 'utf8');
      expect(text, f.name).not.toContain('reposense-dashboard');
    }
  });

  it('AC-047: a foreign Host or Origin gets 403 and no response allows cross-origin reads', async () => {
    const rebinding = await call('GET', `/api/scan?repo=${repoId}`, {
      headers: { Host: 'evil.example' },
    });
    expect(rebinding.status).toBe(403);
    const origin = await call('GET', `/api/scan?repo=${repoId}`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(origin.status).toBe(403);
    for (const r of [
      rebinding,
      origin,
      await call('GET', '/'),
      await call('GET', `/api/repositories`),
    ]) {
      expect(r.headers['access-control-allow-origin']).toBeUndefined();
    }
  });

  it('AC-048: paths, unknown repositories, unknown parameters and invalid refs are rejected with an error code', async () => {
    const bad = [
      `/api/scan?repo=${encodeURIComponent(repo.root)}`,
      '/api/scan?repo=0123456789abcdef',
      `/api/scan?repo=${repoId}&path=${encodeURIComponent(repo.root)}`,
      `/api/branches?repo=${repoId}&cwd=..`,
      `/api/compare?repo=${repoId}&base=--output%3Dx`,
      `/api/compare?repo=${repoId}&base=a..b`,
      `/api/commits/zzzz?repo=${repoId}`,
    ];
    for (const url of bad) {
      const r = await call('GET', url);
      expect([400, 404], `${url}: ${r.body}`).toContain(r.status);
      expect((JSON.parse(r.body) as { error: { code: string } }).error.code, url).toMatch(/^E_/);
    }
  });

  it('AC-049: a second POST /api/scan within the minimum interval gets 429', async () => {
    const first = call('POST', `/api/scan?repo=${repoId}`, { body: {} });
    const second = await call('POST', `/api/scan?repo=${repoId}`, { body: {} });
    expect(second.status).toBe(429);
    expect((await first).status).toBe(200);
    const third = await call('POST', `/api/scan?repo=${repoId}`, { body: {} });
    expect(third.status).toBe(429);
  }, 60_000);

  it('AC-050: every response has the security headers; path traversal never escapes the web root', async () => {
    const responses = [
      await call('GET', '/'),
      await call('GET', `/api/repositories`),
      await call('GET', '/api/nope'),
      await call('GET', '/missing.js'),
    ];
    for (const r of responses) {
      expect(r.headers['content-security-policy']).toContain("default-src 'none'");
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['referrer-policy']).toBe('no-referrer');
      expect(r.headers['x-frame-options']).toBe('DENY');
    }
    for (const p of [
      '/../package.json',
      '/%2e%2e/package.json',
      '/..%2fpackage.json',
      '/%2e%2e%2f%2e%2e%2fpackage.json',
    ]) {
      const r = await call('GET', p, { auth: false });
      expect(r.body, p).not.toContain('"devDependencies"');
      expect([200, 403, 404], p).toContain(r.status);
    }
  });
});

describe('dashboard data', () => {
  interface Branch {
    name: string;
    stale: boolean;
    base: { sync: { status: string; ahead: number; behind: number } | null } | null;
  }

  it('AC-051: the overview data matches `reposense scan --json`', async () => {
    const before = await fingerprint(repo.root);
    const scan = await api<{
      head: { branch: string };
      defaultBranch: { name: string };
      branches: Branch[];
      workingTree: { counts: unknown };
    }>(`/api/scan?repo=${repoId}`);
    assertFingerprintEqual(before, await fingerprint(repo.root));
    const cliScan = JSON.parse(
      (await cli(['scan', '--no-record', '--json'])).stdout,
    ) as typeof scan;
    expect(scan.head.branch).toBe(cliScan.head.branch);
    expect(scan.defaultBranch.name).toBe(cliScan.defaultBranch.name);
    expect(scan.workingTree.counts).toEqual(cliScan.workingTree.counts);
    const byStatus = (b: Branch[]) =>
      b.reduce<Record<string, number>>(
        (acc, x) => ({
          ...acc,
          [x.base?.sync?.status ?? 'none']: (acc[x.base?.sync?.status ?? 'none'] ?? 0) + 1,
        }),
        {},
      );
    expect(byStatus(scan.branches)).toEqual(byStatus(cliScan.branches));
  });

  it('AC-052: branch statuses filter exactly, and the branch detail comparison matches `compare`', async () => {
    const { branches } = await api<{ branches: Branch[] }>(`/api/branches?repo=${repoId}`);
    const behind = branches.filter((b) => b.base?.sync?.status === 'behind').map((b) => b.name);
    expect(behind).toEqual(['behind']);
    const cmp = await api<{ comparison: { sync: unknown; files: Array<{ path: string }> } }>(
      `/api/compare?repo=${repoId}&base=main&head=feature`,
    );
    const cliCmp = JSON.parse(
      (await cli(['compare', 'main', 'feature', '--json'])).stdout,
    ) as typeof cmp;
    expect(cmp.comparison.sync).toEqual(cliCmp.comparison.sync);
    expect(cmp.comparison.files.map((f) => f.path)).toEqual(
      cliCmp.comparison.files.map((f) => f.path),
    );
  });

  it('AC-053: commits match the history use case; commit detail has files and line stats only; changes match the working tree', async () => {
    const commits = await api<{ history: { commits: Array<{ oid: string; subject: string }> } }>(
      `/api/commits?repo=${repoId}&ref=feature&since=3650d`,
    );
    const cliHistory = JSON.parse(
      (await cli(['history', '--ref', 'feature', '--since', '3650d', '--json'])).stdout,
    ) as typeof commits;
    expect(commits.history.commits.map((c) => c.oid)).toEqual(
      cliHistory.history.commits.map((c) => c.oid),
    );
    const oid = commits.history.commits[0]?.oid ?? '';
    const detail = await api<{
      commit: Record<string, unknown>;
      files: Array<Record<string, unknown>>;
    }>(`/api/commits/${oid}?repo=${repoId}`);
    expect(detail.files.map((f) => f.path)).toEqual(['a.txt']);
    for (const f of detail.files)
      expect(Object.keys(f).sort()).toEqual(
        expect.arrayContaining(['insertions', 'deletions', 'path', 'status']),
      );
    expect(JSON.stringify(detail)).not.toMatch(/diff --git|@@ /);
    const changes = await api<{
      workingTree: { unstaged: Array<{ path: string }>; untracked: string[] };
    }>(`/api/changes?repo=${repoId}`);
    const status = JSON.parse((await cli(['status', '--json'])).stdout) as typeof changes;
    expect(changes.workingTree.unstaged).toEqual(status.workingTree.unstaged);
    expect(changes.workingTree.untracked).toEqual(status.workingTree.untracked);
  });

  it('AC-054: two dashboard scans with a commit in between are one dashboard session showing the advanced ref', async () => {
    const h = await mkdtemp(path.join(os.tmpdir(), 'reposense-dashboard-s-'));
    const r = await createRepo({ name: 'reposense-dashboard-sessions' });
    await r.commit('one', { 'x.txt': '1\n' });
    const dash = spawnDashboard(r.root, { ...r.env, REPOSENSE_HOME: h });
    try {
      const url = await new Promise<string>((resolve) => {
        let out = '';
        dash.stdout?.on('data', (d: Buffer) => {
          out += d.toString('utf8');
          const m = /(http:\/\/\S+)/.exec(out);
          if (m?.[1]) resolve(m[1]);
        });
      });
      const [, p, t] = /:(\d+)\/#token=(\w+)/.exec(url) ?? [];
      const saved = { port, token };
      port = Number(p);
      token = t ?? '';
      try {
        const id = (await api<Array<{ id: string }>>('/api/repositories'))[0]?.id ?? '';
        await api(`/api/scan?repo=${id}`, 'POST', {});
        await r.commit('two', { 'x.txt': '2\n' });
        await new Promise((res) => setTimeout(res, 2100));
        await api(`/api/scan?repo=${id}`, 'POST', {});
        const data = await api<{
          sessions: Array<{ source: string }>;
          scans: Array<{ sessionId: string }>;
          diffs: Array<{
            session: { refs?: { advanced: Array<{ ref: string; newCommits: number | null }> } };
          }>;
        }>(`/api/sessions?repo=${id}`);
        expect(data.scans).toHaveLength(2);
        expect(new Set(data.scans.map((s) => s.sessionId)).size).toBe(1);
        expect(data.sessions.map((s) => s.source)).toEqual(['dashboard']);
        expect(data.diffs[0]?.session.refs?.advanced).toEqual([
          expect.objectContaining({ ref: 'refs/heads/main', newCommits: 1 }),
        ]);
      } finally {
        ({ port, token } = saved);
      }
    } finally {
      dash.kill();
      await dash.catch(() => undefined);
      await r.cleanup();
      await rm(h, { recursive: true, force: true });
    }
  }, 90_000);

  it('AC-055: a stale threshold from Settings changes staleness for that scan only and writes no config', async () => {
    await new Promise((res) => setTimeout(res, 2100));
    const strict = await api<{ branches: Branch[] }>(`/api/scan?repo=${repoId}`, 'POST', {
      staleDays: 3650,
    });
    expect(strict.branches.some((b) => b.stale)).toBe(false);
    await new Promise((res) => setTimeout(res, 2100));
    const loose = await api<{ branches: Branch[] }>(`/api/scan?repo=${repoId}`, 'POST', {
      staleDays: 1,
    });
    expect(loose.branches.filter((b) => b.name !== 'main').every((b) => b.stale)).toBe(true);
    const homeFiles = await readdir(home);
    expect(homeFiles).not.toContain('config.json');
    const repoFiles = await readdir(repo.root);
    expect(repoFiles).not.toContain('.reposense.json');
    const bad = await call('POST', `/api/scan?repo=${repoId}`, {
      body: { staleDays: 1, writeConfig: true },
    });
    expect(bad.status).toBe(400);
  }, 60_000);
});

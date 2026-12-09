// CLI acceptance criteria (PRD §17: AC-017, AC-019, AC-021, AC-022, AC-031, AC-036, AC-038,
// AC-041, AC-042; TESTING.md §4.3). Runs the shipped single-file CLI (plugin/dist/reposense.mjs),
// which CI rebuilds and checks is up to date, so these tests exercise exactly what users run.
import { execa } from 'execa';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReportSchema } from '../../src/schemas/report.js';
import { openDatabase } from '../../src/storage/db.js';
import { assertFingerprintEqual, fingerprint } from '../helpers/fingerprint.js';
import { createRepo, type SyntheticRepo } from '../helpers/repo.js';

const BUNDLE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'plugin',
  'dist',
  'reposense.mjs',
);
const ANSI = /\u001b\[/;

let repo: SyntheticRepo;
let home: string;

beforeAll(async () => {
  repo = await createRepo({ name: 'reposense-cli' });
  await repo.commit('initial', { 'README.md': '# cli\nUNIQUE-FILE-CONTENT-7f3a\n' });
  await repo.checkoutNew('feature');
  await repo.commit('feature work', { 'src/a.ts': 'export const a = 1;\n' });
  await repo.checkout('main');
  await repo.write({ 'draft.txt': 'draft\n' });
  home = await mkdtemp(path.join(os.tmpdir(), 'reposense-cli-home-'));
}, 60_000);

afterAll(async () => {
  await repo?.cleanup();
  await rm(home, { recursive: true, force: true });
});

function run(args: string[], options: { env?: Record<string, string>; cwd?: string } = {}) {
  return execa(process.execPath, [BUNDLE, ...args], {
    cwd: options.cwd ?? repo.root,
    env: { ...repo.env, REPOSENSE_HOME: home, ...options.env },
    extendEnv: false,
    reject: false,
    timeout: 60_000,
  });
}

const json = (stdout: string): unknown => JSON.parse(stdout) as unknown;

describe('output formats', () => {
  const commands: string[][] = [
    ['scan', '--no-record'],
    ['status'],
    ['branches'],
    ['compare', 'main', 'feature'],
    ['history', '--since', '3650d'],
    ['since-last-session'],
  ];

  it('AC-022: every command emits JSON that validates against the report schema', async () => {
    for (const args of commands) {
      const result = await run([...args, '--json']);
      expect(result.exitCode, `${args.join(' ')}: ${result.stderr}`).toBe(0);
      const parsed = ReportSchema.safeParse(json(result.stdout));
      expect(
        parsed.success,
        `${args.join(' ')}: ${parsed.success ? '' : JSON.stringify(parsed.error.issues[0])}`,
      ).toBe(true);
    }
  }, 120_000);

  it('AC-021: terminal, markdown and claude output contain no ANSI codes when piped; status words are text', async () => {
    for (const format of ['terminal', 'markdown', 'claude']) {
      const result = await run(['branches', '--format', format], { env: { NO_COLOR: '' } });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).not.toMatch(ANSI);
    }
    const terminal = await run(['branches']);
    expect(terminal.stdout).toMatch(/\bahead\b/);
  }, 60_000);

  it('AC-038: with --verbose and --debug, stdout is still only the JSON report and logs go to stderr', async () => {
    for (const flag of ['--verbose', '--debug']) {
      const result = await run(['scan', '--no-record', '--json', flag]);
      expect(result.exitCode).toBe(0);
      expect(ReportSchema.safeParse(json(result.stdout)).success).toBe(true);
    }
  }, 60_000);

  it('AC-041: terminal and markdown scan output start with the summary, then findings, then branches', async () => {
    for (const format of ['terminal', 'markdown']) {
      const out = (await run(['scan', '--no-record', '--format', format])).stdout;
      const at = (needle: RegExp) => out.search(needle);
      const head = at(/HEAD/);
      const findings = at(/Findings/i);
      const branches = at(/Branches/i);
      expect(head, format).toBeGreaterThanOrEqual(0);
      expect(findings, format).toBeGreaterThan(head);
      expect(branches, format).toBeGreaterThan(findings);
    }
  }, 60_000);

  it('AC-036: two scans of an unchanged repository are identical after removing volatile fields', async () => {
    const strip = (stdout: string) => {
      const r = json(stdout) as Record<string, unknown> & { repository: Record<string, unknown> };
      for (const key of ['generatedAt', 'durationMs', 'scanId', 'session']) delete r[key];
      r.repository.id = null;
      return r;
    };
    const a = await run(['scan', '--no-record', '--json']);
    const b = await run(['scan', '--no-record', '--json']);
    expect(strip(b.stdout)).toEqual(strip(a.stdout));
  }, 60_000);
});

describe('errors (AC-042, TECHNICAL_SPEC §10)', () => {
  let outside: string;
  beforeAll(async () => {
    outside = await mkdtemp(path.join(os.tmpdir(), 'reposense-cli-outside-'));
    await writeFile(
      path.join(outside, 'bad.json'),
      JSON.stringify({ branches: { staleDays: 'soon' } }),
    );
  });
  afterAll(async () => {
    await rm(outside, { recursive: true, force: true });
  });

  const cases: Array<{
    code: string;
    exit: number;
    args: () => string[];
    names: () => string;
    env?: () => Record<string, string>;
  }> = [
    { code: 'E_USAGE', exit: 2, args: () => ['scan', '--bogus'], names: () => '--bogus' },
    { code: 'E_INVALID_INPUT', exit: 2, args: () => ['compare', 'a..b'], names: () => 'a..b' },
    {
      code: 'E_REF_NOT_FOUND',
      exit: 2,
      args: () => ['compare', 'no-such-branch'],
      names: () => 'no-such-branch',
    },
    {
      code: 'E_CONFIG_INVALID',
      exit: 2,
      args: () => ['scan', '--no-record', '--config', path.join(outside, 'bad.json')],
      names: () => 'branches.staleDays',
    },
    {
      code: 'E_CWD_NOT_FOUND',
      exit: 3,
      args: () => ['scan', '--cwd', path.join(outside, 'missing')],
      names: () => 'missing',
    },
    {
      code: 'E_NOT_A_REPO',
      exit: 3,
      args: () => ['scan', '--cwd', outside],
      names: () => path.basename(outside),
      env: () => ({ GIT_CEILING_DIRECTORIES: path.dirname(outside) }),
    },
  ];

  for (const c of cases) {
    it(`AC-042: ${c.code} exits ${c.exit}, names the input, prints a hint, and is JSON with --json`, async () => {
      const env = c.env?.() ?? {};
      const text = await run(c.args(), { env });
      expect(text.exitCode, text.stderr).toBe(c.exit);
      expect(text.stdout).toBe('');
      expect(text.stderr).toContain(c.names());
      expect(text.stderr).toMatch(/^ {2}hint: /m);
      const asJson = await run([...c.args(), '--json'], { env });
      expect(asJson.exitCode).toBe(c.exit);
      expect(json(asJson.stdout)).toMatchObject({ schemaVersion: '1.0', error: { code: c.code } });
    }, 60_000);
  }
});

describe('configuration precedence (AC-031)', () => {
  it('CLI flag > repository config > user config > default, for a number and a string', async () => {
    const userHome = await mkdtemp(path.join(os.tmpdir(), 'reposense-cli-prec-'));
    try {
      const scan = async (extra: string[] = []) => {
        const r = await run(['scan', '--no-record', '--json', ...extra], {
          env: { REPOSENSE_HOME: userHome },
        });
        expect(r.exitCode, r.stderr).toBe(0);
        return json(r.stdout) as {
          branches: Array<{ name: string; stale: boolean }>;
          defaultBranch: { name: string | null; source: string };
        };
      };
      // The default branch is never stale, so look at the others.
      const stale = (r: Awaited<ReturnType<typeof scan>>) =>
        r.branches.filter((b) => b.name !== r.defaultBranch.name).map((b) => b.stale);
      // Commits are dated 2024, so every branch is stale at the 30-day default.
      expect(stale(await scan())).toEqual([true]);
      expect((await scan()).defaultBranch).toMatchObject({ name: 'main' });

      await writeFile(
        path.join(userHome, 'config.json'),
        JSON.stringify({ branches: { staleDays: 1 }, defaultBranch: 'feature' }),
      );
      expect((await scan()).defaultBranch).toMatchObject({ name: 'feature', source: 'config' });

      await writeFile(
        path.join(repo.root, '.reposense.json'),
        JSON.stringify({ branches: { staleDays: 3650 }, defaultBranch: 'main' }),
      );
      const repoLevel = await scan();
      expect(stale(repoLevel)).toEqual([false]);
      expect(repoLevel.defaultBranch).toMatchObject({ name: 'main', source: 'config' });

      expect(stale(await scan(['--stale-days', '1']))).toEqual([true]);
    } finally {
      await rm(path.join(repo.root, '.reposense.json'), { force: true });
      await rm(userHome, { recursive: true, force: true });
    }
  }, 120_000);

  it('environment REPOSENSE_NO_RECORD=1 overrides "scan.record: true" in user config', async () => {
    const userHome = await mkdtemp(path.join(os.tmpdir(), 'reposense-cli-env-'));
    try {
      await writeFile(
        path.join(userHome, 'config.json'),
        JSON.stringify({ scan: { record: true } }),
      );
      const r = await run(['scan', '--json'], {
        env: { REPOSENSE_HOME: userHome, REPOSENSE_NO_RECORD: '1' },
      });
      expect(r.exitCode).toBe(0);
      expect((json(r.stdout) as { scanId?: string }).scanId).toBeUndefined();
    } finally {
      await rm(userHome, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('session recording (AC-017, AC-019)', () => {
  it('AC-019: with no prior scan, since-last-session exits 0 and says there is no baseline', async () => {
    const fresh = await mkdtemp(path.join(os.tmpdir(), 'reposense-cli-fresh-'));
    try {
      const r = await run(['since-last-session'], { env: { REPOSENSE_HOME: fresh } });
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toMatch(/no (previous|prior|earlier) (scan|session|baseline)|no baseline/i);
    } finally {
      await rm(fresh, { recursive: true, force: true });
    }
  }, 60_000);

  it('AC-017: a recorded scan stores one scan row linked to session, repository and worktree, one scan_refs row per ref, and no contents or emails; --no-record writes nothing', async () => {
    const h = await mkdtemp(path.join(os.tmpdir(), 'reposense-cli-db-'));
    try {
      const before = await fingerprint(repo.root);
      expect((await run(['scan', '--no-record'], { env: { REPOSENSE_HOME: h } })).exitCode).toBe(0);
      const recorded = await run(['scan', '--json'], { env: { REPOSENSE_HOME: h } });
      expect(recorded.exitCode).toBe(0);
      assertFingerprintEqual(before, await fingerprint(repo.root));
      const scanId = (json(recorded.stdout) as { scanId?: string }).scanId;
      expect(scanId).toBeDefined();

      const store = await openDatabase({ home: h });
      try {
        const all = <T>(sql: string) => store.db.prepare(sql).all() as T[];
        const scans = all<{ id: string; session_id: string; worktree_id: string }>(
          'SELECT id, session_id, worktree_id FROM scans',
        );
        expect(scans).toHaveLength(1);
        expect(scans[0]?.id).toBe(scanId);
        expect(
          all('SELECT id FROM sessions WHERE id = (SELECT session_id FROM scans)'),
        ).toHaveLength(1);
        expect(
          all(
            'SELECT w.id FROM worktrees w JOIN repositories r ON r.id = w.repository_id WHERE w.id = (SELECT worktree_id FROM scans)',
          ),
        ).toHaveLength(1);
        const refs = (
          await repo.gitText(
            'for-each-ref',
            '--format=%(refname)',
            'refs/heads',
            'refs/remotes',
            'refs/tags',
          )
        )
          .split('\n')
          .filter(Boolean);
        expect(
          all<{ ref_name: string }>('SELECT ref_name FROM scan_refs')
            .map((r) => r.ref_name)
            .sort(),
        ).toEqual(refs.sort());

        // Nothing stored may contain file contents, commit messages or author emails.
        const tables = all<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table'",
        ).map((t) => t.name);
        const dump = JSON.stringify(tables.map((t) => all(`SELECT * FROM "${t}"`)));
        expect(dump).not.toContain('UNIQUE-FILE-CONTENT-7f3a');
        expect(dump).not.toContain('test@example.invalid');
        expect(dump).not.toContain('feature work');
      } finally {
        store.close();
      }
    } finally {
      await rm(h, { recursive: true, force: true });
    }
  }, 60_000);

  it('FR-032: since-last-session warns HISTORY_REWRITTEN for a branch force-rewritten after the baseline', async () => {
    const r2 = await createRepo({ name: 'reposense-cli-rewrite' });
    const h = await mkdtemp(path.join(os.tmpdir(), 'reposense-cli-rewrite-'));
    const cli = (args: string[]) =>
      execa(process.execPath, [BUNDLE, ...args], { cwd: r2.root, env: { ...r2.env, REPOSENSE_HOME: h }, extendEnv: false, reject: false, timeout: 60_000 });
    try {
      const m0 = await r2.commit('M0', { 'README.md': '# r\n' });
      await r2.checkoutNew('x');
      await r2.commit('X1', { 'x.txt': '1\n' });
      await r2.checkout('main');
      expect((await cli(['scan', '--json'])).exitCode).toBe(0);
      await r2.git('branch', '-f', 'x', m0);
      await r2.checkout('x');
      await r2.commit('X1 again', { 'x.txt': '2\n' });
      await r2.checkout('main');

      const r = await cli(['since-last-session', '--json']);
      expect(r.exitCode).toBe(0);
      const report = ReportSchema.parse(json(r.stdout));
      expect(report.command === 'since-last-session' ? report.findings.filter((f) => f.code === 'HISTORY_REWRITTEN') : []).toEqual([
        expect.objectContaining({ severity: 'warning', subject: { type: 'branch', name: 'x' } }),
      ]);
    } finally {
      await r2.cleanup();
      await rm(h, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('no network access (AC-034, NFR-006, SEC-009)', () => {
  it('every command succeeds with an unreachable remote and network protocols disabled, without starting a transport', async () => {
    const r = await createRepo({ name: 'reposense-offline' });
    const trace = path.join(r.baseDir, 'git-trace.log');
    try {
      await r.commit('initial', { 'f.txt': 'f\n' });
      // TEST-NET-3 address: never routable, so any connection attempt would hang or fail.
      await r.git('remote', 'add', 'origin', 'https://203.0.113.1/x.git');
      await r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      // GIT_ALLOW_PROTOCOL=file blocks https/ssh/git transports; GIT_TRACE records every process Git starts.
      const env = {
        ...r.env,
        REPOSENSE_HOME: path.join(r.baseDir, 'home-rs'),
        GIT_ALLOW_PROTOCOL: 'file',
        GIT_TRACE: trace,
      };
      for (const args of [
        ['scan'],
        ['status'],
        ['branches', '--remote'],
        ['compare', 'origin/main'],
        ['history'],
        ['since-last-session'],
      ]) {
        const result = await run([...args, '--json'], { env, cwd: r.root });
        expect(result.exitCode, `${args.join(' ')}: ${result.stderr}`).toBe(0);
      }
      const log = await readFile(trace, 'utf8');
      expect(log).toMatch(/built-in: git (for-each-ref|rev-parse)/);
      expect(log).not.toMatch(
        /remote-https|remote-http|upload-pack|ls-remote|git fetch|git-remote/,
      );
    } finally {
      await r.cleanup();
    }
  }, 120_000);
});

// Performance budgets (AC-033, NFR-001, NFR-002; TECHNICAL_SPEC.md §13; TESTING.md §9). Runs the
// shipped CLI against generated reference repositories: `npm run bench` (small and medium), or
// with REPOSENSE_BENCH=large for the nightly large repository. Budgets are the Linux numbers; on
// Windows and macOS they are doubled, as TECHNICAL_SPEC §13 allows. Results are written to
// bench-results.json for the CI artifact.
import { execa } from 'execa';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { benchRepo, SPECS, type BenchRepo, type BenchSpec } from './generate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BUNDLE = path.join(ROOT, 'plugin', 'dist', 'reposense.mjs');
const FACTOR = process.platform === 'linux' ? 1 : 2;
const RUNS = 10;
// Reports the CLI's own peak RSS (Git children excluded) on stderr when the process exits.
const RSS_PROBE = `data:text/javascript,process.on('exit',()=>process.stderr.write('\\nRSS_KB='+process.resourceUsage().maxRSS+'\\n'))`;

const names = (process.env.REPOSENSE_BENCH ?? 'small,medium').split(',') as Array<BenchSpec['name']>;
const results: Record<string, Record<string, number>> = {};

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? Number.NaN;
}

async function timed(fn: () => Promise<unknown>, runs = RUNS): Promise<number[]> {
  await fn(); // warm-up: file cache and Git's index
  const out: number[] = [];
  for (let i = 0; i < runs; i += 1) {
    const t = performance.now();
    await fn();
    out.push(performance.now() - t);
  }
  return out;
}

const cli = (repo: BenchRepo, home: string, args: string[], input?: string) =>
  execa(process.execPath, ['--import', RSS_PROBE, BUNDLE, ...args], {
    cwd: repo.root,
    env: { ...repo.env, REPOSENSE_HOME: home },
    extendEnv: false,
    ...(input === undefined ? {} : { input }),
    timeout: 120_000,
  });

afterAll(async () => {
  await writeFile(path.join(ROOT, 'bench-results.json'), `${JSON.stringify({ platform: process.platform, node: process.version, factor: FACTOR, results }, null, 2)}\n`);
  console.table(results);
});

it('AC-033: CLI cold start (`reposense --version`) within 250 ms p95', async () => {
  const samples = await timed(() => execa(process.execPath, [BUNDLE, '--version']));
  // Bare Node startup, recorded so slow machines (antivirus, cold disks) can be told apart.
  const node = await timed(() => execa(process.execPath, ['-e', '0']));
  results.coldStart = { p95: Math.round(p95(samples)), nodeP95: Math.round(p95(node)), budget: 250 * FACTOR };
  expect(p95(samples)).toBeLessThanOrEqual(250 * FACTOR);
}, 120_000);

for (const name of names) {
  const spec = SPECS[name];
  describe(`${name} repository`, () => {
    let repo: BenchRepo;
    let home: string;

    it(`generates the ${name} reference repository`, async () => {
      repo = await benchRepo(spec);
      home = await mkdtemp(path.join(os.tmpdir(), `reposense-bench-home-${name}-`));
    }, 1_800_000);

    it(`AC-033: scan within budget on the ${name} repository`, async () => {
      const budget = { small: 700, medium: 2000, large: 10_000 }[name] * FACTOR;
      let rssKb = 0;
      const samples = await timed(
        async () => {
          const r = await cli(repo, home, ['scan', '--no-record', '--json']);
          rssKb = Math.max(rssKb, Number(/RSS_KB=(\d+)/.exec(r.stderr)?.[1] ?? 0));
          const report = JSON.parse(r.stdout) as { complete: boolean; branchesAnalyzed: number };
          expect(report.complete).toBe(true);
        },
        name === 'large' ? 3 : RUNS,
      );
      results[`scan-${name}`] = { p50: Math.round(samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)] ?? 0), p95: Math.round(p95(samples)), budget, rssMb: Math.round(rssKb / 1024) };
      expect(p95(samples)).toBeLessThanOrEqual(budget);
      if (name === 'large') expect(rssKb / 1024).toBeLessThanOrEqual(200);
    }, 1_800_000);

    it(`AC-033: status within 1.2 × git status + 300 ms on the ${name} repository`, async () => {
      const git = p95(await timed(() => execa('git', ['status', '--porcelain=v2', '--branch'], { cwd: repo.root, env: repo.env, extendEnv: false })));
      const ours = p95(await timed(() => cli(repo, home, ['status', '--json'])));
      const budget = (1.2 * git + 300) * FACTOR;
      results[`status-${name}`] = { gitP95: Math.round(git), p95: Math.round(ours), budget: Math.round(budget) };
      expect(ours).toBeLessThanOrEqual(budget);
    }, 1_800_000);

    it(`AC-033: branches recorded on the ${name} repository`, async () => {
      const samples = await timed(() => cli(repo, home, ['branches', '--json']));
      results[`branches-${name}`] = { p95: Math.round(p95(samples)) };
    }, 1_800_000);

    it(`AC-033, NFR-002: the hook finishes within hook.budgetMs + 500 ms on the ${name} repository`, async () => {
      const input = JSON.stringify({ session_id: `bench-${name}`, cwd: repo.root, hook_event_name: 'SessionStart', source: 'startup' });
      const samples = await timed(async () => {
        const r = await cli(repo, home, ['hook', 'claude-session-start'], input);
        expect(r.exitCode).toBe(0);
      });
      results[`hook-${name}`] = { p95: Math.round(p95(samples)), budget: 5500 };
      // The hook enforces its own budget, so this one is not doubled on slower platforms.
      expect(p95(samples)).toBeLessThanOrEqual(5000 + 500);
      await rm(home, { recursive: true, force: true });
    }, 1_800_000);
  });
}

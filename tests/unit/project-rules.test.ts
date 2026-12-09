// Project rules enforced in CI: runtime dependencies (AC-039, NFR-012), module boundaries (AC-040,
// NFR-013), and acceptance-criteria traceability (AGENTS.md §9: every AC has a test naming it).
import { ESLint } from 'eslint';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

async function testSources(dir: string): Promise<string> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  const files = entries
    .filter((e) => e.isFile() && /\.(test|perf)\.tsx?$/.test(e.name))
    .map((e) => path.join(e.parentPath, e.name));
  return (await Promise.all(files.map((f) => readFile(f, 'utf8')))).join('\n');
}

describe('project rules', () => {
  it('AC-037: CI enforces 85 % line coverage for src/git, analyzers, core and session', async () => {
    const config = (await import('../../vitest.config.js')).default as {
      test?: { coverage?: { thresholds?: Record<string, unknown> } };
    };
    const thresholds = config.test?.coverage?.thresholds ?? {};
    for (const dir of ['git', 'analyzers', 'core', 'session'])
      expect(thresholds[`src/${dir}/**`]).toEqual({ lines: 85 });
    const ci = await readFile(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    expect(ci).toContain('npm run test:coverage');
  });

  it('AC-039: runtime dependencies are exactly the approved list (TECHNICAL_SPEC.md §4)', async () => {
    const pkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies ?? {}).sort()).toEqual(['commander', 'execa', 'zod']);
  });

  it('AC-040: the lint boundary rule rejects core modules that import src/cli or src/integrations', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    for (const dir of [
      'core',
      'session',
      'analyzers',
      'git',
      'storage',
      'formatters',
      'config',
      'schemas',
    ]) {
      for (const target of ['../integrations/claude/hook.js', '../cli/index.js']) {
        const [result] = await eslint.lintText(`import '${target}';\n`, {
          filePath: path.join(ROOT, 'src', dir, 'boundary-probe.ts'),
        });
        expect(
          result?.messages.map((m) => m.ruleId),
          `${dir} -> ${target}`,
        ).toContain('no-restricted-imports');
      }
    }
  }, 60_000);

  it('every acceptance criterion in PRD §17 is referenced by a test, apart from the pending list', async () => {
    const prd = await readFile(path.join(ROOT, 'PRD.md'), 'utf8');
    const all = [...new Set([...prd.matchAll(/^\| (AC-\d{3}) \|/gm)].map((m) => m[1] ?? ''))];
    expect(all.length).toBeGreaterThan(50);
    const tests =
      (await testSources(path.join(ROOT, 'tests'))) +
      (await testSources(path.join(ROOT, 'web', 'src')));
    const tested = new Set([...tests.matchAll(/AC-\d{3}/g)].map((m) => m[0]));
    // Pending ACs live in a JSON file so that naming them does not count as testing them.
    const { pending } = JSON.parse(
      await readFile(path.join(ROOT, 'tests', 'acceptance-pending.json'), 'utf8'),
    ) as { pending: Record<string, string> };
    const PENDING_ACS = new Set(Object.keys(pending));
    const untested = all.filter((id) => !tested.has(id) && !PENDING_ACS.has(id));
    const stalePending = [...PENDING_ACS].filter((id) => tested.has(id));
    expect(untested, 'untested acceptance criteria').toEqual([]);
    expect(stalePending, 'tested ACs still listed as pending').toEqual([]);
  });
});

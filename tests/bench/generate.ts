// Deterministic reference repositories for performance tests (TESTING.md §9). Built with
// `git fast-import`, which writes 50k commits in seconds, and cached by spec: a repository is
// reused when its `.bench-spec` marker matches. Fixtures are the only code that mutates Git state,
// and only inside the bench directory.
import { execa } from 'execa';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface BenchSpec {
  name: 'small' | 'medium' | 'large';
  commits: number;
  localBranches: number;
  remoteRefs: number;
  files: number;
  dirty: number;
}

export const SPECS: Record<BenchSpec['name'], BenchSpec> = {
  small: { name: 'small', commits: 1_000, localBranches: 10, remoteRefs: 10, files: 500, dirty: 5 },
  medium: { name: 'medium', commits: 50_000, localBranches: 100, remoteRefs: 100, files: 20_000, dirty: 50 },
  large: { name: 'large', commits: 1_000_000, localBranches: 500, remoteRefs: 500, files: 200_000, dirty: 500 },
};

export interface BenchRepo {
  root: string;
  env: Record<string, string>;
}

const BASE_TS = 1_700_000_000;
const filePath = (i: number) => `src/d${String(i % 200).padStart(3, '0')}/f${i}.txt`;
const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;

function benchEnv(dir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.toUpperCase().startsWith('GIT_')) env[k] = v;
  return { ...env, GIT_CONFIG_GLOBAL: path.join(dir, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', HOME: dir, USERPROFILE: dir, LC_ALL: 'C', TZ: 'UTC', NO_COLOR: '1' };
}

/** Writes the fast-import stream for `spec` in chunks, so the large repository never sits in memory. */
async function* stream(spec: BenchSpec): AsyncGenerator<string> {
  const who = (i: number) => `Bench <bench@example.invalid> ${BASE_TS + i * 60} +0000`;
  // Mark k (1-based) is the k-th commit on main.
  let chunk = `commit refs/heads/main\nmark :1\ncommitter ${who(0)}\n${data('initial')}`;
  for (let f = 0; f < spec.files; f += 1) {
    chunk += `M 644 inline ${filePath(f)}\n${data(`file ${f}`)}`;
    if (chunk.length > 1 << 20) {
      yield chunk;
      chunk = '';
    }
  }
  for (let c = 2; c <= spec.commits; c += 1) {
    chunk += `commit refs/heads/main\nmark :${c}\ncommitter ${who(c)}\n${data(`change ${c}`)}M 644 inline ${filePath((c * 7919) % spec.files)}\n${data(`rev ${c}`)}`;
    if (chunk.length > 1 << 20) {
      yield chunk;
      chunk = '';
    }
  }
  // Local branches fork from main at spread-out points; every third gets its own commits.
  let mark = spec.commits;
  for (let b = 0; b < spec.localBranches; b += 1) {
    const fork = Math.max(1, spec.commits - ((b * 37) % Math.min(spec.commits, 500)));
    chunk += `reset refs/heads/b${b}\nfrom :${fork}\n\n`;
    if (b % 3 === 0) {
      for (let k = 0; k < 2; k += 1) {
        mark += 1;
        chunk += `commit refs/heads/b${b}\nmark :${mark}\ncommitter ${who(mark)}\n${data(`branch ${b} work ${k}`)}M 644 inline branch-${b}.txt\n${data(`b${b} ${k}`)}`;
      }
    }
  }
  for (let r = 0; r < spec.remoteRefs; r += 1) {
    const at = r === 0 ? spec.commits : Math.max(1, spec.commits - ((r * 53) % Math.min(spec.commits, 700)));
    chunk += `reset refs/remotes/origin/${r === 0 ? 'main' : `b${r}`}\nfrom :${at}\n\n`;
  }
  yield chunk;
}

export async function benchRepo(spec: BenchSpec): Promise<BenchRepo> {
  const dir = path.join(process.env.REPOSENSE_BENCH_DIR ?? path.join(os.tmpdir(), 'reposense-bench'), spec.name);
  const root = path.join(dir, 'repo');
  const env = benchEnv(dir);
  const marker = path.join(dir, '.bench-spec');
  const wanted = JSON.stringify(spec);
  if (existsSync(marker) && (await readFile(marker, 'utf8')) === wanted) return { root, env };

  await rm(dir, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  await writeFile(env.GIT_CONFIG_GLOBAL ?? '', '[user]\n\tname = Bench\n\temail = bench@example.invalid\n[core]\n\tautocrlf = false\n[gc]\n\tauto = 0\n');
  const git = (args: string[]) => execa('git', args, { cwd: root, env, extendEnv: false });
  await git(['init', '-q', '-b', 'main']);
  const importer = execa('git', ['fast-import', '--quiet'], { cwd: root, env, extendEnv: false, stdin: 'pipe' });
  for await (const chunk of stream(spec)) {
    if (!importer.stdin?.write(chunk)) await new Promise((resolve) => importer.stdin?.once('drain', resolve));
  }
  importer.stdin?.end();
  await importer;

  // Unreachable remote (no network is ever attempted), origin/HEAD, and upstreams for half the branches.
  await git(['remote', 'add', 'origin', 'https://203.0.113.1/bench.git']);
  await git(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
  const upstreams = Array.from({ length: Math.floor(spec.localBranches / 2) }, (_, b) => `[branch "b${b}"]\n\tremote = origin\n\tmerge = refs/heads/b${b}\n`).join('');
  await writeFile(path.join(root, '.git', 'config'), (await readFile(path.join(root, '.git', 'config'), 'utf8')) + '[branch "main"]\n\tremote = origin\n\tmerge = refs/heads/main\n' + upstreams);
  await git(['reset', '-q', '--hard', 'main']);
  for (let d = 0; d < spec.dirty; d += 1) await writeFile(path.join(root, filePath((d * 101) % spec.files)), `dirty ${d}\n`);
  await writeFile(marker, wanted);
  return { root, env };
}

// Repository discovery, in-progress operations, worktrees, remotes and remote freshness
// (FR-001, FR-005, FR-006, FR-007; BRANCH_ANALYSIS.md §8, §11).
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { firstLine, type GitRunner } from '../git/runner.js';
import { parseWorktreeList } from '../git/parsers.js';
import { RepoSenseError } from '../schemas/errors.js';
import type { Operation, RemoteFreshness, RemoteInfo, WorktreeInfo } from '../schemas/report.js';
import { stripUrlCredentials } from '../schemas/text.js';

export interface RepoHandle {
  git: GitRunner;
  /** Canonical absolute worktree root; every Git command runs here. */
  root: string;
  gitDir: string;
  commonDir: string;
  /** Basename of the main worktree root. */
  name: string;
  isLinkedWorktree: boolean;
  shallow: boolean;
}

/** Canonical path: realpath, upper-case drive letter on Windows (TECHNICAL_SPEC.md §15). */
export async function canonicalPath(p: string): Promise<string> {
  const real = await realpath(p);
  return process.platform === 'win32' ? real.replace(/^[a-z]:/, (d: string) => d.toUpperCase()) : real;
}

/** Key for comparing paths: case-insensitive on Windows and macOS. */
export function pathKey(p: string): string {
  const normalized = path.normalize(p);
  return process.platform === 'win32' || process.platform === 'darwin' ? normalized.toLowerCase() : normalized;
}

export async function discoverRepository(git: GitRunner, cwd: string): Promise<RepoHandle> {
  let dir: string;
  try {
    if (!(await stat(cwd)).isDirectory()) throw new Error('not a directory');
    dir = await canonicalPath(cwd);
  } catch {
    throw new RepoSenseError('E_CWD_NOT_FOUND', `directory does not exist: ${cwd}`, {
      hint: 'pass an existing directory with --cwd <path>',
    });
  }
  const probe = await git.run(dir, [
    'rev-parse', '--is-bare-repository', '--is-inside-work-tree', '--is-shallow-repository', '--git-dir', '--git-common-dir',
  ]);
  if (probe.exitCode !== 0) {
    const reason = firstLine(probe.stderr);
    const dubious = /dubious ownership/i.test(reason);
    throw new RepoSenseError('E_NOT_A_REPO', `not a Git repository: ${dir}${dubious ? ' (Git refused: dubious ownership)' : ''}`, {
      hint: dubious
        ? 'Git\'s safe.directory protection applies; see docs/TROUBLESHOOTING.md (RepoSense never bypasses it)'
        : 'run RepoSense inside a Git working tree, or pass --cwd <path>',
    });
  }
  const [bare, inside, shallow, gitDirRaw = '', commonDirRaw = ''] = probe.stdout.toString('utf8').split(/\r?\n/);
  if (bare === 'true') {
    throw new RepoSenseError('E_BARE_REPO', `bare repositories are not supported: ${dir}`, {
      hint: 'run RepoSense inside a worktree of the repository',
    });
  }
  if (inside !== 'true') {
    throw new RepoSenseError('E_NOT_A_REPO', `not inside a Git working tree: ${dir}`, {
      hint: 'run RepoSense inside a Git working tree (not inside the .git directory), or pass --cwd <path>',
    });
  }
  const root = await canonicalPath((await git.text(dir, ['rev-parse', '--show-toplevel'])).trim());
  const gitDir = await canonicalPath(path.resolve(dir, gitDirRaw));
  const commonDir = await canonicalPath(path.resolve(dir, commonDirRaw));
  const isLinkedWorktree = pathKey(gitDir) !== pathKey(commonDir);
  // The main worktree root is the parent of the common .git directory in the usual layout.
  const mainRoot = path.basename(commonDir) === '.git' ? path.dirname(commonDir) : root;
  return { git, root, gitDir, commonDir, name: path.basename(mainRoot), isLinkedWorktree, shallow: shallow === 'true' };
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** In-progress operation from Git's state files in this worktree's Git dir (FR-005). */
export async function detectOperation(gitDir: string): Promise<Operation> {
  const at = (name: string) => path.join(gitDir, name);
  if (await exists(at('rebase-merge'))) {
    const parts = [(await exists(at('rebase-merge/interactive'))) ? 'interactive' : 'merge backend'];
    try {
      const step = (await readFile(at('rebase-merge/msgnum'), 'utf8')).trim();
      const end = (await readFile(at('rebase-merge/end'), 'utf8')).trim();
      if (/^\d+$/.test(step) && /^\d+$/.test(end)) parts.push(`step ${step}/${end}`);
    } catch {
      // step information is optional
    }
    return { state: 'rebase', detail: parts.join(', ') };
  }
  if (await exists(at('rebase-apply'))) {
    return { state: 'rebase', detail: (await exists(at('rebase-apply/applying'))) ? 'am session' : 'apply backend' };
  }
  if (await exists(at('MERGE_HEAD'))) return { state: 'merge', detail: null };
  if (await exists(at('CHERRY_PICK_HEAD'))) return { state: 'cherry-pick', detail: null };
  if (await exists(at('REVERT_HEAD'))) return { state: 'revert', detail: null };
  if (await exists(at('BISECT_LOG'))) return { state: 'bisect', detail: null };
  return { state: 'none', detail: null };
}

export async function listWorktrees(repo: RepoHandle): Promise<WorktreeInfo[]> {
  const z = repo.git.capabilities.worktreeListZ;
  const out = await repo.git.text(repo.root, z ? ['worktree', 'list', '--porcelain', '-z'] : ['worktree', 'list', '--porcelain']);
  const currentKey = pathKey(repo.root);
  return parseWorktreeList(out, z)
    .filter((w) => !w.bare)
    .map((w, index) => {
      const native = path.resolve(w.path);
      return {
        path: native,
        branch: w.branchRef?.startsWith('refs/heads/') ? w.branchRef.slice(11) : null,
        oid: w.oid,
        isCurrent: pathKey(native) === currentKey,
        isMain: index === 0,
        locked: w.locked,
        prunable: w.prunable,
      };
    });
}

/** Remote names and credential-free URLs (FR-007, SEC-006). Sorted by name. */
export async function listRemotes(repo: RepoHandle): Promise<RemoteInfo[]> {
  const names = (await repo.git.text(repo.root, ['remote'])).split(/\r?\n/).filter(Boolean);
  if (names.length === 0) return [];
  const urls = new Map<string, string>();
  const res = await repo.git.run(repo.root, ['config', '--null', '--get-regexp', '^remote\\..*\\.url$']);
  if (res.exitCode === 0) {
    for (const entry of res.stdout.toString('utf8').split('\0')) {
      const nl = entry.indexOf('\n');
      if (nl === -1) continue;
      const key = entry.slice(0, nl);
      const name = key.slice('remote.'.length, -'.url'.length);
      if (!urls.has(name)) urls.set(name, stripUrlCredentials(entry.slice(nl + 1)));
    }
  }
  return names.sort().map((name) => ({ name, url: urls.get(name) ?? null }));
}

/**
 * Last fetch time from FETCH_HEAD modification times (BRANCH_ANALYSIS.md §8). Only file metadata
 * is read; FETCH_HEAD contents (which contain remote URLs) are never read.
 */
export async function remoteFreshness(
  commonDir: string,
  thresholds: { freshHours: number; staleDays: number },
  now: Date = new Date(),
): Promise<RemoteFreshness> {
  const candidates = [path.join(commonDir, 'FETCH_HEAD')];
  try {
    for (const entry of await readdir(path.join(commonDir, 'worktrees'))) {
      candidates.push(path.join(commonDir, 'worktrees', entry, 'FETCH_HEAD'));
    }
  } catch {
    // no linked worktrees
  }
  let latest: number | null = null;
  for (const file of candidates) {
    try {
      const mtime = (await stat(file)).mtimeMs;
      if (latest === null || mtime > latest) latest = mtime;
    } catch {
      // absent
    }
  }
  if (latest === null) return { lastFetchAt: null, ageHours: null, state: 'unknown', basis: 'FETCH_HEAD' };
  const ageHours = Math.max(0, Math.round(((now.getTime() - latest) / 3_600_000) * 10) / 10);
  const state = ageHours <= thresholds.freshHours ? 'fresh' : ageHours <= thresholds.staleDays * 24 ? 'aging' : 'stale';
  return { lastFetchAt: new Date(latest).toISOString(), ageHours, state, basis: 'FETCH_HEAD' };
}

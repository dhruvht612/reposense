// HEAD and working-tree state (FR-002, FR-004, FR-024) from one `git status --porcelain=v2`
// plus staged/unstaged numstat.
import { parseNumstatZ, parseRefLines, parseStatusV2, parseTrack, statusFromLetter, syncFrom } from '../git/parsers.js';
import type { FileChange, HeadInfo, UpstreamInfo, WorkingTree } from '../schemas/report.js';
import type { RepoHandle } from './repository.js';

const DIFF_FLAGS = ['--numstat', '-z', '--find-renames', '--no-ext-diff', '--no-textconv'];

export interface WorkingTreeOptions {
  untracked: 'normal' | 'no';
  maxFiles: number;
}

function byPath(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/** Upstream of a branch from for-each-ref (BRANCH_ANALYSIS.md §6). */
export function upstreamFrom(upstreamRef: string, track: string): UpstreamInfo {
  if (upstreamRef === '') return { state: 'none', name: null, ref: null, sync: null };
  const name = upstreamRef.replace(/^refs\/(remotes|heads)\//, '');
  const t = parseTrack(track);
  if (t.gone) return { state: 'gone', name, ref: upstreamRef, sync: null };
  return { state: 'tracking', name, ref: upstreamRef, sync: syncFrom(t.ahead, t.behind) };
}

export async function analyzeWorkingTree(
  repo: RepoHandle,
  options: WorkingTreeOptions,
): Promise<{ head: HeadInfo; workingTree: WorkingTree }> {
  const [statusOut, stagedOut, unstagedOut] = await Promise.all([
    repo.git.text(repo.root, ['status', '--porcelain=v2', '-z', '--branch', `--untracked-files=${options.untracked}`]),
    repo.git.text(repo.root, ['diff', '--cached', ...DIFF_FLAGS]),
    repo.git.text(repo.root, ['diff', ...DIFF_FLAGS]),
  ]);
  const status = parseStatusV2(statusOut);

  let upstream: UpstreamInfo | null = null;
  if (status.branch !== null) {
    const out = await repo.git.text(repo.root, [
      'for-each-ref', '--format=%(upstream)%00%(upstream:track,nobracket)', `refs/heads/${status.branch}`,
    ]);
    const [fields] = parseRefLines(out);
    upstream = fields ? upstreamFrom(fields[0] ?? '', fields[1] ?? '') : { state: 'none', name: null, ref: null, sync: null };
  }
  const head: HeadInfo = {
    branch: status.branch,
    oid: status.oid,
    detached: status.branch === null,
    unborn: status.oid === null,
    upstream,
  };

  const stagedStats = new Map(parseNumstatZ(stagedOut).map((s) => [s.path, s]));
  const unstagedStats = new Map(parseNumstatZ(unstagedOut).map((s) => [s.path, s]));
  const staged: FileChange[] = [];
  const unstaged: FileChange[] = [];
  const untracked: string[] = [];
  const conflicted: string[] = [];
  const deleted = new Set<string>();
  let renamed = 0;

  for (const e of status.entries) {
    if (e.kind === 'untracked') {
      untracked.push(e.path);
      continue;
    }
    if (e.kind === 'unmerged') {
      conflicted.push(e.path);
      continue;
    }
    const x = e.xy.charAt(0);
    const y = e.xy.charAt(1);
    if (x === 'D' || y === 'D') deleted.add(e.path);
    if (x !== '.') {
      const s = stagedStats.get(e.path);
      const change: FileChange = { path: e.path, status: statusFromLetter(x), insertions: s?.insertions ?? null, deletions: s?.deletions ?? null };
      if ((x === 'R' || x === 'C') && e.origPath !== undefined) {
        change.previousPath = e.origPath;
        if (x === 'R') renamed++;
      }
      staged.push(change);
    }
    if (y !== '.') {
      const s = unstagedStats.get(e.path);
      unstaged.push({ path: e.path, status: statusFromLetter(y), insertions: s?.insertions ?? null, deletions: s?.deletions ?? null });
    }
  }

  const sum = (m: Map<string, { insertions: number | null; deletions: number | null }>) => {
    let insertions = 0;
    let deletions = 0;
    for (const v of m.values()) {
      insertions += v.insertions ?? 0;
      deletions += v.deletions ?? 0;
    }
    return { insertions, deletions };
  };
  const cap = options.maxFiles;
  const truncated = [staged, unstaged, untracked, conflicted].some((list) => list.length > cap);
  const counts = {
    staged: staged.length,
    unstaged: unstaged.length,
    untracked: untracked.length,
    conflicted: conflicted.length,
    deleted: deleted.size,
    renamed,
  };
  const workingTree: WorkingTree = {
    clean: counts.staged + counts.unstaged + counts.untracked + counts.conflicted === 0,
    counts,
    staged: staged.sort(byPath).slice(0, cap),
    unstaged: unstaged.sort(byPath).slice(0, cap),
    untracked: untracked.sort().slice(0, cap),
    conflicted: conflicted.sort().slice(0, cap),
    untrackedScanned: options.untracked !== 'no',
    lineStats: { staged: sum(stagedStats), unstaged: sum(unstagedStats) },
    truncated,
  };
  return { head, workingTree };
}

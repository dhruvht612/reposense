// Branch inventory, default branch detection and synchronization (FR-003, FR-010 - FR-019).
// Semantics are normative in docs/BRANCH_ANALYSIS.md; section numbers are referenced inline.
import path from 'node:path';
import { parseRefLines, syncFrom } from '../git/parsers.js';
import type { BranchInfo, DefaultBranch, RemoteInfo, SyncInfo } from '../schemas/report.js';
import { pathKey, type RepoHandle } from './repository.js';
import { upstreamFrom } from './working-tree.js';

const DAY_MS = 86_400_000;

export interface LocalRef {
  ref: string;
  name: string;
  oid: string;
  upstreamRef: string;
  track: string;
  upstreamRemote: string;
  committedAt: number;
  worktreePath: string;
}

export interface RemoteRef {
  ref: string;
  oid: string;
  committedAt: number;
  symref: string;
}

export interface RefInventory {
  local: LocalRef[];
  remote: RemoteRef[];
}

/** One for-each-ref per namespace (BRANCH_ANALYSIS.md §5.1). */
export async function loadRefs(repo: RepoHandle): Promise<RefInventory> {
  const [localOut, remoteOut] = await Promise.all([
    repo.git.text(repo.root, [
      'for-each-ref',
      '--format=%(refname)%00%(objectname)%00%(upstream)%00%(upstream:track,nobracket)%00%(upstream:remotename)%00%(committerdate:unix)%00%(worktreepath)',
      'refs/heads/',
    ]),
    repo.git.text(repo.root, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(committerdate:unix)%00%(symref)', 'refs/remotes/']),
  ]);
  const local = parseRefLines(localOut).map(([ref = '', oid = '', upstreamRef = '', track = '', upstreamRemote = '', date = '0', worktreePath = '']) => ({
    ref,
    name: ref.replace(/^refs\/heads\//, ''),
    oid,
    upstreamRef,
    track,
    upstreamRemote,
    committedAt: Number(date) * 1000,
    worktreePath,
  }));
  const remote = parseRefLines(remoteOut).map(([ref = '', oid = '', date = '0', symref = '']) => ({
    ref,
    oid,
    committedAt: Number(date) * 1000,
    symref,
  }));
  return { local, remote };
}

/** Primary remote (BRANCH_ANALYSIS.md §2). */
export function primaryRemote(remotes: RemoteInfo[], currentUpstreamRemote: string | null): string | null {
  if (currentUpstreamRemote && remotes.some((r) => r.name === currentUpstreamRemote)) return currentUpstreamRemote;
  if (remotes.some((r) => r.name === 'origin')) return 'origin';
  return remotes.length === 1 ? (remotes[0]?.name ?? null) : null;
}

/** Ordered default-branch strategies and base ref selection (BRANCH_ANALYSIS.md §3). */
export async function detectDefaultBranch(
  repo: RepoHandle,
  refs: RefInventory,
  primary: string | null,
  options: { configured: string | null; baseRef: 'remote' | 'local' },
): Promise<DefaultBranch> {
  const localSet = new Set(refs.local.map((r) => r.name));
  const remoteSet = new Set(refs.remote.filter((r) => r.symref === '').map((r) => r.ref));
  const remoteRef = (name: string) => (primary ? `refs/remotes/${primary}/${name}` : null);
  const hasRemote = (name: string) => {
    const r = remoteRef(name);
    return r !== null && remoteSet.has(r);
  };

  const build = (name: string, source: DefaultBranch['source'], confidence: DefaultBranch['confidence']): DefaultBranch => {
    const localRef = localSet.has(name) ? `refs/heads/${name}` : null;
    const remote = hasRemote(name) ? remoteRef(name) : null;
    const comparisonRef = options.baseRef === 'remote' ? (remote ?? localRef) : (localRef ?? remote);
    return { name, localRef, comparisonRef, source, confidence };
  };

  // 1. Configured override.
  if (options.configured && (hasRemote(options.configured) || localSet.has(options.configured))) {
    return build(options.configured, 'config', 'high');
  }
  // 2. Primary remote's HEAD symref, if its target exists.
  if (primary) {
    const head = refs.remote.find((r) => r.ref === `refs/remotes/${primary}/HEAD`);
    const prefix = `refs/remotes/${primary}/`;
    if (head && head.symref.startsWith(prefix) && remoteSet.has(head.symref)) {
      return build(head.symref.slice(prefix.length), 'remote-head', 'high');
    }
  }
  // 3. Conventional name on the primary remote.
  for (const name of ['main', 'master']) if (hasRemote(name)) return build(name, 'conventional-name', 'medium');
  // 4. Conventional local name.
  const conventional = ['main', 'master'].filter((n) => localSet.has(n));
  if (conventional[0]) return build(conventional[0], 'conventional-name', conventional.length > 1 ? 'low' : 'medium');
  // 5. init.defaultBranch, if that local branch exists.
  const init = await repo.git.run(repo.root, ['config', '--get', 'init.defaultBranch']);
  const initName = init.exitCode === 0 ? init.stdout.toString('utf8').trim() : '';
  if (initName && localSet.has(initName)) return build(initName, 'init-default-branch', 'low');
  // 6. Unknown: never guessed (UX-009).
  return { name: null, localRef: null, comparisonRef: null, source: 'unknown', confidence: 'none' };
}

/** Converts a simple glob (`*` within a segment, `**` across) into a RegExp. */
function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*');
  return new RegExp(`^${escaped}$`);
}

export interface BranchAnalysisOptions {
  maxBranches: number;
  staleDays: number;
  ignore: string[];
  now?: Date;
}

/** Ahead/behind of many refs against one base (BRANCH_ANALYSIS.md §5.3). */
async function syncAgainstBase(repo: RepoHandle, refs: string[], base: string): Promise<Map<string, SyncInfo | null>> {
  const result = new Map<string, SyncInfo | null>();
  const counts = new Map<string, [number, number]>();
  if (repo.git.capabilities.aheadBehind && refs.every((r) => r.startsWith('refs/heads/'))) {
    const out = await repo.git.text(repo.root, ['for-each-ref', `--format=%(refname)%00%(ahead-behind:${base})`, ...refs]);
    for (const [ref = '', ab = ''] of parseRefLines(out)) {
      const m = /^(\d+) (\d+)$/.exec(ab.trim());
      if (m) counts.set(ref, [Number(m[1]), Number(m[2])]);
    }
  }
  await Promise.all(
    refs
      .filter((ref) => !counts.has(ref))
      .map(async (ref) => {
        const res = await repo.git.run(repo.root, ['rev-list', '--left-right', '--count', '--end-of-options', `${ref}...${base}`]);
        const m = /^(\d+)\s+(\d+)/.exec(res.stdout.toString('utf8'));
        if (res.exitCode === 0 && m) counts.set(ref, [Number(m[1]), Number(m[2])]);
      }),
  );
  // Both sides non-zero may mean "no common history" (§10): confirm with merge-base.
  await Promise.all(
    refs.map(async (ref) => {
      const c = counts.get(ref);
      if (!c) {
        result.set(ref, null);
        return;
      }
      const [ahead, behind] = c;
      let related = true;
      if (ahead > 0 && behind > 0) {
        const mb = await repo.git.run(repo.root, ['merge-base', ref, base]);
        related = mb.exitCode === 0;
      }
      result.set(ref, syncFrom(ahead, behind, related));
    }),
  );
  return result;
}

export async function analyzeBranches(
  repo: RepoHandle,
  refs: RefInventory,
  defaultBranch: DefaultBranch,
  currentBranch: string | null,
  options: BranchAnalysisOptions,
): Promise<{ branches: BranchInfo[]; analyzed: number; skipped: number }> {
  const now = (options.now ?? new Date()).getTime();
  const ignore = options.ignore.map(globToRegExp);
  const candidates = refs.local.filter((r) => r.name === currentBranch || !ignore.some((re) => re.test(r.name)));
  const byRecent = [...candidates].sort((a, b) => b.committedAt - a.committedAt || (a.name < b.name ? -1 : 1));
  const mustHave = byRecent.filter((r) => r.name === currentBranch || r.name === defaultBranch.name);
  const selected = [...mustHave, ...byRecent.filter((r) => !mustHave.includes(r)).slice(0, Math.max(0, options.maxBranches - mustHave.length))];

  const base = defaultBranch.comparisonRef;
  const compared = base ? selected.filter((r) => r.ref !== base).map((r) => r.ref) : [];
  const sync = base && compared.length > 0 ? await syncAgainstBase(repo, compared, base) : new Map<string, SyncInfo | null>();
  const rootKey = pathKey(repo.root);

  const branches = selected.map((r): BranchInfo => {
    const isDefault = r.name === defaultBranch.name;
    const ageMs = Math.max(0, now - r.committedAt);
    const s = base && r.ref !== base ? (sync.get(r.ref) ?? null) : null;
    const worktree = r.worktreePath ? path.resolve(r.worktreePath) : null;
    return {
      name: r.name,
      ref: r.ref,
      oid: r.oid,
      isCurrent: r.name === currentBranch,
      checkedOutIn: worktree && pathKey(worktree) !== rootKey ? worktree : null,
      tipCommittedAt: new Date(r.committedAt).toISOString(),
      ageDays: Math.floor(ageMs / DAY_MS),
      upstream: upstreamFrom(r.upstreamRef, r.track),
      base: base && r.ref !== base ? { ref: base, sync: s } : null,
      stale: !isDefault && ageMs > options.staleDays * DAY_MS,
      // §9: reachable from the base ref <=> ahead === 0. The base itself is trivially merged.
      mergedIntoDefault: !base ? null : r.ref === base ? true : s ? s.ahead === 0 && s.status !== 'unrelated' : null,
    };
  });
  return { branches, analyzed: selected.length, skipped: candidates.length - selected.length };
}

/** Remote-tracking branches with no local branch of the same name (`branches --remote`). */
export async function analyzeRemoteOnly(
  repo: RepoHandle,
  refs: RefInventory,
  base: string | null,
  max: number,
): Promise<{ name: string; ref: string; oid: string; sync: SyncInfo | null }[]> {
  const localNames = new Set(refs.local.map((r) => r.name));
  const remoteOnly = refs.remote
    .filter((r) => r.symref === '' && r.ref !== base)
    .map((r) => ({ ...r, name: r.ref.replace(/^refs\/remotes\//, '') }))
    .filter((r) => !localNames.has(r.name.slice(r.name.indexOf('/') + 1)))
    .sort((a, b) => b.committedAt - a.committedAt)
    .slice(0, max);
  const sync = base && remoteOnly.length > 0 ? await syncAgainstBase(repo, remoteOnly.map((r) => r.ref), base) : new Map<string, SyncInfo | null>();
  return remoteOnly.map((r) => ({ name: r.name, ref: r.ref, oid: r.oid, sync: sync.get(r.ref) ?? null }));
}

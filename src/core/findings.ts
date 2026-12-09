// Finding derivation (DATA_MODEL.md §7, FR-044). Analyzers report facts; severity is decided here.
import type {
  BranchInfo,
  DefaultBranch,
  Finding,
  HeadInfo,
  Operation,
  RemoteFreshness,
  RemoteInfo,
  ScanError,
  WorkingTree,
} from '../schemas/report.js';

const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 } as const;

export function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      (a.code < b.code ? -1 : a.code > b.code ? 1 : 0) ||
      (a.subject.name < b.subject.name ? -1 : a.subject.name > b.subject.name ? 1 : 0),
  );
}

export function shortRef(ref: string): string {
  return ref.replace(/^refs\/(heads|remotes)\//, '');
}

/** UX-003 qualifier for statements about remote-tracking refs. */
export function freshnessPhrase(f: RemoteFreshness): string {
  if (f.ageHours === null) return 'time of last fetch unknown';
  return `as of the last fetch (${agePhrase(f.ageHours)})`;
}

export function agePhrase(hours: number): string {
  if (hours < 1) return 'less than an hour ago';
  if (hours < 48) return `${Math.round(hours)} hour${Math.round(hours) === 1 ? '' : 's'} ago`;
  return `${Math.round(hours / 24)} days ago`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export interface FindingInput {
  repositoryName: string;
  head: HeadInfo;
  operation?: Operation;
  workingTree?: WorkingTree;
  defaultBranch?: DefaultBranch;
  branches?: BranchInfo[];
  branchesSkipped?: number;
  remotes?: RemoteInfo[];
  remoteFreshness?: RemoteFreshness;
  shallow?: boolean;
  scanErrors?: ScanError[];
}

/** FR-032, DATA_MODEL.md §7: one warning per ref whose baseline tip is no longer in its history. */
export function rewrittenFindings(rewritten: ReadonlyArray<{ ref: string; from: string; to: string }>): Finding[] {
  return rewritten.map(({ ref, from, to }) => ({
    code: 'HISTORY_REWRITTEN' as const,
    severity: 'warning' as const,
    subject: { type: 'branch' as const, name: shortRef(ref) },
    message: `${shortRef(ref)} was rewritten since the last session; its previous tip is no longer in its history.`,
    data: { ref, from, to },
  }));
}

export function deriveFindings(input: FindingInput): Finding[] {
  const out: Finding[] = [];
  const repo = { type: 'repository' as const, name: input.repositoryName };
  const { head, operation, workingTree: wt, defaultBranch: db, remoteFreshness: fresh } = input;
  const isRemoteBase = db?.comparisonRef?.startsWith('refs/remotes/') ?? false;
  const qualifier = isRemoteBase && fresh ? `, ${freshnessPhrase(fresh)}` : '';
  const defaultName = db?.name ?? 'main';

  if (operation && operation.state !== 'none') {
    out.push({
      code: 'OPERATION_IN_PROGRESS', severity: 'critical', subject: repo,
      message: `A ${operation.state} is in progress${operation.detail ? ` (${operation.detail})` : ''}.`,
      data: { state: operation.state }, suggestion: { kind: 'inspect', command: 'git status' },
    });
  }
  if (wt && wt.counts.conflicted > 0) {
    out.push({
      code: 'MERGE_CONFLICTS', severity: 'critical', subject: repo,
      message: `${plural(wt.counts.conflicted, 'file')} with merge conflicts.`,
      data: { conflicted: wt.counts.conflicted }, suggestion: { kind: 'inspect', command: 'git status' },
    });
  }
  if (head.detached && (!operation || operation.state === 'none')) {
    out.push({
      code: 'DETACHED_HEAD', severity: 'warning', subject: repo,
      message: `HEAD is detached at ${head.oid?.slice(0, 7) ?? 'unknown'}; new commits will not be on a branch.`,
      suggestion: { kind: 'inspect', command: 'git log -1' },
    });
  }
  if (head.unborn) {
    out.push({ code: 'UNBORN_BRANCH', severity: 'info', subject: repo, message: `Branch ${head.branch ?? ''} has no commits yet.`.replace('  ', ' ') });
  }
  if (wt && wt.counts.staged + wt.counts.unstaged > 0) {
    out.push({
      code: 'WORKING_TREE_DIRTY', severity: 'warning', subject: repo,
      message: `Uncommitted changes: ${wt.counts.staged} staged, ${wt.counts.unstaged} unstaged ${wt.counts.staged + wt.counts.unstaged === 1 ? 'file' : 'files'}.`,
      data: { staged: wt.counts.staged, unstaged: wt.counts.unstaged },
      suggestion: { kind: 'inspect', command: 'reposense status' },
    });
  }
  if (wt && wt.counts.untracked > 0) {
    out.push({
      code: 'UNTRACKED_FILES', severity: 'info', subject: repo,
      message: `${plural(wt.counts.untracked, 'untracked file')}.`,
      data: { untracked: wt.counts.untracked }, suggestion: { kind: 'inspect', command: 'reposense status' },
    });
  }

  const up = head.upstream;
  if (head.branch && up?.state === 'tracking' && up.sync && up.name) {
    const where = up.ref?.startsWith('refs/remotes/') && fresh ? ` (${freshnessPhrase(fresh)})` : '';
    const subject = { type: 'branch' as const, name: head.branch };
    if (up.sync.status === 'behind') {
      out.push({
        code: 'CURRENT_BEHIND_UPSTREAM', severity: 'warning', subject,
        message: `${head.branch} is ${plural(up.sync.behind, 'commit')} behind ${up.name}${where}.`,
        data: { behind: up.sync.behind },
        suggestion: { kind: 'user-action', command: 'git pull', description: 'Bring in upstream commits if you choose to.' },
      });
    } else if (up.sync.status === 'diverged') {
      out.push({
        code: 'CURRENT_DIVERGED_UPSTREAM', severity: 'warning', subject,
        message: `${head.branch} and ${up.name} have diverged: ${up.sync.ahead} ahead, ${up.sync.behind} behind${where}.`,
        data: { ahead: up.sync.ahead, behind: up.sync.behind },
        suggestion: { kind: 'inspect', command: 'git log --oneline --left-right HEAD...@{upstream}' },
      });
    } else if (up.sync.status === 'ahead') {
      out.push({
        code: 'CURRENT_AHEAD_UPSTREAM', severity: 'info', subject,
        message: `${head.branch} has ${plural(up.sync.ahead, 'commit')} not on ${up.name}${where}.`,
        data: { ahead: up.sync.ahead }, suggestion: { kind: 'inspect', command: 'git log --oneline @{upstream}..HEAD' },
      });
    }
  }

  if (db && db.source === 'unknown' && !head.unborn) {
    out.push({
      code: 'DEFAULT_BRANCH_UNKNOWN', severity: 'warning', subject: repo,
      message: 'The default branch could not be determined; branch comparisons against it are unavailable.',
      suggestion: { kind: 'inspect', command: 'reposense branches', description: 'Set "defaultBranch" in .reposense.json to configure it.' },
    });
  }

  const branches = input.branches ?? [];
  const base = db?.comparisonRef ? shortRef(db.comparisonRef) : null;
  const othersBehind: string[] = [];
  const othersGone: string[] = [];
  const stale: BranchInfo[] = [];
  for (const b of branches) {
    const sync = b.base?.sync;
    const isDefault = b.name === db?.name;
    if (isDefault && sync && sync.behind > 0 && isRemoteBase) {
      out.push({
        code: 'LOCAL_DEFAULT_BEHIND_REMOTE', severity: 'info', subject: { type: 'branch', name: b.name },
        message: `Local ${b.name} is ${plural(sync.behind, 'commit')} behind ${base}${qualifier}.`,
        data: { behind: sync.behind },
      });
    } else if (!isDefault && sync && (sync.status === 'behind' || sync.status === 'diverged')) {
      if (b.isCurrent) {
        out.push({
          code: 'BRANCH_BEHIND_DEFAULT', severity: 'warning', subject: { type: 'branch', name: b.name },
          message: `${b.name} is ${plural(sync.behind, 'commit')} behind ${base}${sync.ahead > 0 ? ` (and ${sync.ahead} ahead)` : ''}${qualifier}.`,
          data: { ahead: sync.ahead, behind: sync.behind, baseRef: db?.comparisonRef },
          suggestion: { kind: 'inspect', command: `reposense compare ${defaultName}` },
        });
      } else {
        othersBehind.push(b.name);
      }
    }
    if (!isDefault && sync?.status === 'unrelated') {
      out.push({
        code: 'BRANCH_UNRELATED', severity: b.isCurrent ? 'warning' : 'info', subject: { type: 'branch', name: b.name },
        message: `${b.name} shares no history with ${base}${input.shallow ? ' (no common history found; shallow clone)' : ''}.`,
      });
    }
    if (b.upstream.state === 'gone') {
      if (b.isCurrent) {
        out.push({
          code: 'UPSTREAM_GONE', severity: 'warning', subject: { type: 'branch', name: b.name },
          message: `Upstream ref ${b.upstream.name ?? ''} of ${b.name} no longer exists locally.`,
          suggestion: { kind: 'inspect', command: 'reposense branches' },
        });
      } else othersGone.push(b.name);
    }
    if (b.isCurrent && !isDefault && b.upstream.state === 'none' && sync && sync.ahead > 0) {
      out.push({
        code: 'NO_UPSTREAM', severity: 'info', subject: { type: 'branch', name: b.name },
        message: `${b.name} has no upstream and ${plural(sync.ahead, 'commit')} not on ${base}.`,
      });
    }
    if (b.stale) stale.push(b);
    if (b.checkedOutIn) {
      out.push({
        code: 'BRANCH_CHECKED_OUT_ELSEWHERE', severity: 'info', subject: { type: 'branch', name: b.name },
        message: `${b.name} is checked out in worktree ${b.checkedOutIn}.`,
        suggestion: { kind: 'inspect', command: 'git worktree list' },
      });
    }
  }
  if (othersBehind.length > 0) {
    out.push({
      code: 'BRANCH_BEHIND_DEFAULT', severity: 'info', subject: { type: 'repository', name: input.repositoryName },
      message: `${plural(othersBehind.length, 'other branch')} ${othersBehind.length === 1 ? 'is' : 'are'} behind ${base}${qualifier}: ${othersBehind.slice(0, 5).join(', ')}${othersBehind.length > 5 ? ', …' : ''}.`.replace('branchs', 'branches'),
      data: { branches: othersBehind }, suggestion: { kind: 'inspect', command: 'reposense branches --sort behind' },
    });
  }
  if (othersGone.length > 0) {
    out.push({
      code: 'UPSTREAM_GONE', severity: 'info', subject: repo,
      message: `${othersGone.length} ${othersGone.length === 1 ? 'branch has an upstream' : 'branches have upstreams'} that no longer exist locally: ${othersGone.slice(0, 5).join(', ')}${othersGone.length > 5 ? ', …' : ''}.`,
      data: { branches: othersGone }, suggestion: { kind: 'inspect', command: 'reposense branches' },
    });
  }
  if (stale.length > 0) {
    const names = stale.map((b) => `${b.name} (${b.ageDays}d)`);
    out.push({
      code: 'STALE_BRANCH', severity: 'info', subject: repo,
      message: `${stale.length} ${stale.length === 1 ? 'branch has' : 'branches have'} had no commits for a long time: ${names.slice(0, 5).join(', ')}${names.length > 5 ? ', …' : ''}.`,
      data: { branches: stale.map((b) => b.name) }, suggestion: { kind: 'inspect', command: 'reposense branches --sort recent' },
    });
  }

  if (input.remotes) {
    if (input.remotes.length === 0) {
      out.push({ code: 'NO_REMOTES', severity: 'info', subject: repo, message: 'This repository has no remotes; comparisons use local branches only.' });
    } else if (fresh) {
      const fetch = { kind: 'user-action' as const, command: 'git fetch', description: 'Refresh remote-tracking refs if you want current remote data.' };
      if (fresh.state === 'aging' || fresh.state === 'stale') {
        out.push({
          code: fresh.state === 'aging' ? 'REMOTE_REFS_AGING' : 'REMOTE_REFS_STALE',
          severity: fresh.state === 'aging' ? 'info' : 'warning', subject: repo,
          message: `Remote-tracking refs were last updated ${agePhrase(fresh.ageHours ?? 0)}; remote comparisons may be out of date.`,
          data: { lastFetchAt: fresh.lastFetchAt }, suggestion: fetch,
        });
      } else if (fresh.state === 'unknown') {
        out.push({
          code: 'REMOTE_FRESHNESS_UNKNOWN', severity: 'info', subject: repo,
          message: 'Time of last fetch unknown; remote comparisons reflect local remote-tracking refs only.', suggestion: fetch,
        });
      }
    }
  }
  if (input.shallow) {
    out.push({ code: 'SHALLOW_REPOSITORY', severity: 'info', subject: repo, message: 'Shallow clone: commit counts may be incomplete.' });
  }
  if (input.branchesSkipped && input.branchesSkipped > 0) {
    out.push({
      code: 'BRANCHES_TRUNCATED', severity: 'info', subject: repo,
      message: `${input.branchesSkipped} older ${input.branchesSkipped === 1 ? 'branch was' : 'branches were'} not analyzed (limit reached).`,
      data: { skipped: input.branchesSkipped }, suggestion: { kind: 'inspect', command: 'reposense branches --max-branches 200' },
    });
  }
  if (input.scanErrors && input.scanErrors.length > 0) {
    out.push({
      code: 'SCAN_INCOMPLETE', severity: 'warning', subject: repo,
      message: `Part of the analysis failed: ${input.scanErrors.map((e) => e.analyzer).join(', ')}.`,
      suggestion: { kind: 'inspect', command: 'reposense scan --verbose' },
    });
  }
  return sortFindings(out);
}

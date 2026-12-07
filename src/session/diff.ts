import type { ScanReport, SessionSection } from '../schemas/report.js';
import type { Snapshot } from '../storage/store.js';

export interface SessionDiffInput {
  baseline: Snapshot | null;
  current: ScanReport;
  /** Current snapshot refs (same shape as stored) for ref comparison. */
  currentRefs: Array<{ refName: string; oid: string }>;
  /** True when both baseline and current recorded path lists (storage.recordPaths enabled). */
  pathsAvailable: boolean;
  /** Current default-branch comparison ref OID, if known (for defaultBranchAdvancedBy). */
  currentDefaultComparisonOid?: string | null;
  /** Baseline scan was recorded in future relative to now? (clock skew note) */
  clockSkew?: boolean;
}

function refMap(refs: Array<{ refName: string; oid: string }>): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of refs) m.set(r.refName, r.oid);
  return m;
}

/**
 * Compares the current state with the previous recorded snapshot (SESSION_TRACKING.md §6).
 *
 * This function is deliberately Git-free so it stays a pure module. Callers that want exact
 * advanced/rewritten classification must add ancestry checks in `record.ts`; until then every
 * ref whose tip changed is reported conservatively as rewritten with an unknown commit count.
 */
export function computeSessionSection(input: SessionDiffInput): SessionSection {
  if (!input.baseline) {
    return {
      status: 'no-baseline',
      notes: ['No previous session recorded for this worktree. Run `reposense scan` to record one.'],
    };
  }

  const beforeRefs = refMap(input.baseline.refs.map((r) => ({ refName: r.refName, oid: r.oid })));
  const afterRefs = refMap(input.currentRefs);
  const added: Array<{ ref: string; oid: string }> = [];
  const deleted: Array<{ ref: string; oid: string; merged: boolean }> = [];
  const advanced: Array<{ ref: string; from: string; to: string; newCommits: number }> = [];
  const rewritten: Array<{ ref: string; from: string; to: string; newCommits: number | null }> = [];

  for (const [ref, oid] of afterRefs) {
    if (!beforeRefs.has(ref)) added.push({ ref, oid });
  }
  for (const [ref, oid] of beforeRefs) {
    if (!afterRefs.has(ref)) {
      // "merged into default" needs Git ancestry, which this pure module does not run.
      deleted.push({ ref, oid, merged: false });
    }
  }
  for (const [ref, from] of beforeRefs) {
    const to = afterRefs.get(ref);
    if (!to || to === from) continue;
    // Without Git ancestry we cannot prove a fast-forward, so classify conservatively.
    rewritten.push({ ref, from, to, newCommits: null });
  }

  const headBefore = { branch: input.baseline.scan.headBranch, oid: input.baseline.scan.headOid };
  const headAfter = { branch: input.current.head.branch, oid: input.current.head.oid };
  const headChanged = headBefore.branch !== headAfter.branch || headBefore.oid !== headAfter.oid;

  const beforeWT = {
    staged: input.baseline.scan.stagedCount,
    unstaged: input.baseline.scan.unstagedCount,
    untracked: input.baseline.scan.untrackedCount,
    conflicted: input.baseline.scan.conflictedCount,
  };
  const afterWT = {
    staged: input.current.workingTree.counts.staged,
    unstaged: input.current.workingTree.counts.unstaged,
    untracked: input.current.workingTree.untrackedScanned ? input.current.workingTree.counts.untracked : null,
    conflicted: input.current.workingTree.counts.conflicted,
  };

  const notes: string[] = [];
  if (input.clockSkew) notes.push('Baseline scan timestamp is in the future relative to this run; clock skew suspected.');
  if (!input.pathsAvailable) notes.push('Dirty path lists unavailable for one or both snapshots; only counts compared.');
  if (rewritten.length > 0) {
    notes.push('Changed refs were classified as rewritten because ancestry could not be verified.');
  }

  // Path diffs only when both snapshots recorded paths.
  let newlyDirty: string[] = [];
  let newlyClean: string[] = [];
  if (input.pathsAvailable) {
    const before = new Set(input.baseline.paths.map((p) => `${p.category}\0${p.path}`));
    const after = new Set<string>();
    const collect = (category: 'staged' | 'unstaged' | 'untracked' | 'conflicted', values: string[]) => {
      for (const v of values) after.add(`${category}\0${v}`);
    };
    collect('staged', input.current.workingTree.staged.map((f) => f.path));
    collect('unstaged', input.current.workingTree.unstaged.map((f) => f.path));
    collect('untracked', input.current.workingTree.untracked);
    collect('conflicted', input.current.workingTree.conflicted);
    newlyDirty = [...new Set([...after].filter((k) => !before.has(k)).map((k) => k.split('\0')[1] ?? k))].sort();
    newlyClean = [...new Set([...before].filter((k) => !after.has(k)).map((k) => k.split('\0')[1] ?? k))].sort();
  }

  // Default-branch progress: zero when unchanged; unknown (null) when the OID moved because
  // proving a fast-forward would require Git ancestry.
  let defaultBranchAdvancedBy: number | null | undefined = undefined;
  const baselineBaseOid = input.baseline.scan.defaultComparisonOid;
  const currentBaseOid = input.currentDefaultComparisonOid ?? null;
  if (baselineBaseOid && currentBaseOid) {
    defaultBranchAdvancedBy = baselineBaseOid === currentBaseOid ? 0 : null;
  }

  const beforeFetch = input.baseline.scan.lastFetchAt;
  const afterFetch = input.current.remoteFreshness.lastFetchAt;
  const fetchedSinceBaseline = beforeFetch && afterFetch ? afterFetch > beforeFetch : null;

  const newlyMerged: string[] = [];

  return {
    status: 'compared',
    baseline: {
      scanId: input.baseline.scan.id,
      sessionId: input.baseline.scan.sessionId,
      recordedAt: input.baseline.scan.startedAt,
      toolVersion: input.baseline.scan.toolVersion,
    },
    summary: {
      refsAdvanced: advanced.length,
      refsAdded: added.length,
      refsDeleted: deleted.length,
      refsRewritten: rewritten.length,
      newlyMerged,
    },
    head: { before: headBefore, after: headAfter, changed: headChanged },
    refs: { added, deleted, advanced, rewritten },
    newlyMerged,
    ...(defaultBranchAdvancedBy !== undefined ? { defaultBranchAdvancedBy } : {}),
    workingTree: {
      before: beforeWT,
      after: afterWT,
      newlyDirty,
      newlyClean,
      pathsAvailable: input.pathsAvailable,
    },
    fetchedSinceBaseline,
    ...(notes.length ? { notes } : {}),
  };
}

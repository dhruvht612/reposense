import type { ScanReport, SessionSection } from '../schemas/report.js';
import type { Snapshot } from '../storage/store.js';

/** A ref as both snapshots store it (DATA_MODEL.md §5, scan_refs). */
export interface DiffRef {
  refName: string;
  oid: string;
  baseAhead?: number | null;
  mergedIntoDefault?: number | null;
}

/**
 * Git ancestry facts gathered by record.ts, so this module stays Git-free (SESSION_TRACKING.md §6).
 * A ref missing from `changed` was not checked (Git failed or the deadline passed) and is
 * classified conservatively as rewritten.
 */
export interface Ancestry {
  /** Per changed ref: commits added when the baseline tip is an ancestor of the current tip,
   *  `false` when it is not (rewritten), `null` when a commit is missing (FR-034). */
  changed: ReadonlyMap<string, number | false | null>;
  /** Deleted refs whose baseline tip is contained in the current default branch. */
  deletedMerged: ReadonlySet<string>;
  /** Commits added to the default branch since the baseline; null when it was rewritten. */
  defaultBranchAdvancedBy?: number | null;
}

export interface SessionDiffInput {
  baseline: Snapshot | null;
  current: ScanReport;
  /** Current snapshot refs (same shape as stored) for ref comparison. */
  currentRefs: DiffRef[];
  /** Ancestry facts; without them every changed ref is reported as rewritten. */
  ancestry?: Ancestry;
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

/** Refs whose tip changed between the snapshots: the set record.ts runs ancestry checks for. */
export function changedRefs(baseline: Snapshot, currentRefs: DiffRef[]): Array<{ ref: string; from: string; to: string }> {
  const after = refMap(currentRefs);
  return baseline.refs.flatMap((r) => {
    const to = after.get(r.refName);
    return to && to !== r.oid ? [{ ref: r.refName, from: r.oid, to }] : [];
  });
}

/** Compares the current state with the previous recorded snapshot (SESSION_TRACKING.md §6). */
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
    if (!afterRefs.has(ref)) deleted.push({ ref, oid, merged: input.ancestry?.deletedMerged.has(ref) ?? false });
  }
  const missing: string[] = [];
  let unchecked = 0;
  for (const { ref, from, to } of changedRefs(input.baseline, input.currentRefs)) {
    const fact = input.ancestry?.changed.get(ref);
    if (typeof fact === 'number') {
      advanced.push({ ref, from, to, newCommits: fact });
      continue;
    }
    // Not an ancestor (force-push, rebase, reset), a missing commit, or not checked.
    rewritten.push({ ref, from, to, newCommits: null });
    if (fact === null) missing.push(ref);
    else if (fact === undefined) unchecked += 1;
  }

  // Newly merged (FR-033): a local branch with its own commits at the baseline that the default
  // branch now contains (BRANCH_ANALYSIS.md §9). Both snapshots record the merged flag.
  const current = new Map(input.currentRefs.map((r) => [r.refName, r]));
  const newlyMerged = input.baseline.refs
    .filter((b) => b.refName.startsWith('refs/heads/') && (b.baseAhead ?? 0) > 0 && b.mergedIntoDefault !== 1)
    .filter((b) => current.get(b.refName)?.mergedIntoDefault === 1)
    .map((b) => b.refName)
    .sort();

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
  if (missing.length > 0) {
    notes.push(`Baseline commits are no longer available for ${missing.length} ref(s) (garbage-collected or recorded in another clone); classified as rewritten.`);
  }
  if (unchecked > 0) {
    notes.push(`${unchecked} changed ref(s) were classified as rewritten because ancestry could not be verified.`);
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

  // Default-branch progress: zero when unchanged; otherwise from ancestry, null when unknown.
  let defaultBranchAdvancedBy: number | null | undefined = undefined;
  const baselineBaseOid = input.baseline.scan.defaultComparisonOid;
  const currentBaseOid = input.currentDefaultComparisonOid ?? null;
  if (baselineBaseOid && currentBaseOid) {
    defaultBranchAdvancedBy = baselineBaseOid === currentBaseOid ? 0 : (input.ancestry?.defaultBranchAdvancedBy ?? null);
  }

  const beforeFetch = input.baseline.scan.lastFetchAt;
  const afterFetch = input.current.remoteFreshness.lastFetchAt;
  const fetchedSinceBaseline = beforeFetch && afterFetch ? afterFetch > beforeFetch : null;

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

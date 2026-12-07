import type { ScanReport } from '../schemas/report.js';
import type { DbScanPath, DbScanRef } from '../storage/store.js';

export interface ScanSnapshotInput {
  report: ScanReport;
  /** Remote-tracking refs analyzed (optional but recommended; DATA_MODEL 5.2). */
  remoteRefs?: Array<{
    ref: string; // refs/remotes/origin/main
    oid: string;
    tipCommittedAt?: string | null;
  }>;
  /** Canonical OID for default comparison ref, when known. */
  defaultComparisonOid?: string | null;
  recordPaths: boolean;
  maxFiles: number;
}

export interface ScanSnapshot {
  refs: DbScanRef[];
  paths: DbScanPath[];
  defaultComparisonOid: string | null;
}

function cap<T>(items: T[], max: number): T[] {
  return items.length > max ? items.slice(0, max) : items;
}

export function buildScanSnapshot(input: ScanSnapshotInput): ScanSnapshot {
  const refs: DbScanRef[] = [];
  const { report } = input;

  for (const branch of report.branches) {
    refs.push({
      scanId: '',
      refName: branch.ref,
      oid: branch.oid,
      upstreamRef: branch.upstream.ref,
      upstreamState: branch.upstream.state,
      upstreamAhead: branch.upstream.sync?.ahead ?? null,
      upstreamBehind: branch.upstream.sync?.behind ?? null,
      baseAhead: branch.base?.sync?.ahead ?? null,
      baseBehind: branch.base?.sync?.behind ?? null,
      mergedIntoDefault: branch.mergedIntoDefault === null ? null : branch.mergedIntoDefault ? 1 : 0,
      tipCommittedAt: branch.tipCommittedAt ?? null,
    });
  }

  for (const remote of input.remoteRefs ?? []) {
    // Don't duplicate if already present (shouldn't happen).
    if (refs.some((r) => r.refName === remote.ref)) continue;
    refs.push({
      scanId: '',
      refName: remote.ref,
      oid: remote.oid,
      upstreamRef: null,
      upstreamState: null,
      upstreamAhead: null,
      upstreamBehind: null,
      baseAhead: null,
      baseBehind: null,
      mergedIntoDefault: null,
      tipCommittedAt: remote.tipCommittedAt ?? null,
    });
  }

  // Ensure default comparison ref is represented when we know its OID (helps default-branch progress diff).
  const cmpRef = report.defaultBranch.comparisonRef;
  const cmpOid = input.defaultComparisonOid ?? null;
  if (cmpRef && cmpOid && !refs.some((r) => r.refName === cmpRef)) {
    refs.push({
      scanId: '',
      refName: cmpRef,
      oid: cmpOid,
      upstreamRef: null,
      upstreamState: null,
      upstreamAhead: null,
      upstreamBehind: null,
      baseAhead: null,
      baseBehind: null,
      mergedIntoDefault: null,
      tipCommittedAt: null,
    });
  }

  refs.sort((a, b) => a.refName.localeCompare(b.refName));

  const paths: DbScanPath[] = [];
  if (input.recordPaths) {
    const max = Math.max(1, input.maxFiles);
    for (const f of cap(report.workingTree.staged, max)) paths.push({ scanId: '', path: f.path, category: 'staged' });
    for (const f of cap(report.workingTree.unstaged, max)) paths.push({ scanId: '', path: f.path, category: 'unstaged' });
    for (const p of cap(report.workingTree.untracked, max)) paths.push({ scanId: '', path: p, category: 'untracked' });
    for (const p of cap(report.workingTree.conflicted, max)) paths.push({ scanId: '', path: p, category: 'conflicted' });
  }

  return { refs, paths, defaultComparisonOid: cmpOid };
}

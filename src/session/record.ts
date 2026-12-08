import { countCommits, isAncestor, resolveCommit } from '../analyzers/history.js';
import type { RepoHandle } from '../analyzers/repository.js';
import { resolveHome } from '../config/config.js';
import type { EffectiveConfig } from '../schemas/config.js';
import { RepoSenseError } from '../schemas/errors.js';
import type { ScanReport, SessionSection } from '../schemas/report.js';
import { openDatabase } from '../storage/db.js';
import {
  getScanSnapshot,
  hashOriginUrl,
  insertScan,
  pruneScans,
  resolveSession,
  selectBaselineScan,
  upsertRepository,
  upsertWorktree,
  type ScanTrigger,
  type SessionSource,
  type Snapshot,
} from '../storage/store.js';
import { changedRefs, computeSessionSection, type Ancestry, type DiffRef } from './diff.js';
import { buildScanSnapshot } from './snapshot.js';

export interface RecordScanInput {
  report: ScanReport;
  config: EffectiveConfig;
  home?: string;
  trigger: ScanTrigger;
  sessionSource: SessionSource;
  externalSessionId?: string | null;
  /**
   * Persist the current scan. When false the baseline is still compared read-only, which is what
   * `since-last-session` does unless `--record` is given (docs/CLI_REFERENCE.md).
   */
  persist?: boolean;
  /** Explicit baseline overrides (CLI --scan / --session). */
  baselineScanId?: string | null;
  baselineSessionId?: string | null;
  /** The analyzed repository: ancestry checks and the default-branch OID are read from it. */
  repo: RepoHandle;
  /** Remote-tracking refs analyzed, for snapshot completeness (optional). */
  remoteRefs?: Array<{ ref: string; oid: string; tipCommittedAt?: string | null }>;
  /** Optional warning sink; storage failures are swallowed but can be reported. */
  onWarn?: (message: string) => void;
}

export interface RecordScanResult {
  scanId?: string;
  session: SessionSection;
}

function unavailable(message: string): SessionSection {
  return { status: 'unavailable', notes: [message] };
}

function baselineRecordedPaths(baseline: { paths: Array<unknown>; scan: { stagedCount: number; unstagedCount: number; untrackedCount: number | null; conflictedCount: number } }): boolean {
  if (baseline.paths.length > 0) return true;
  // Empty paths can mean "clean and recorded" or "not recorded". Treat as recorded only when counts are all zero/null-untracked.
  return baseline.scan.stagedCount === 0 && baseline.scan.unstagedCount === 0 && (baseline.scan.untrackedCount ?? 0) === 0 && baseline.scan.conflictedCount === 0;
}

/**
 * Ancestry facts for the session diff (SESSION_TRACKING.md §6; FR-032-FR-034). Git calls share
 * the runner's concurrency limit. A failed check leaves the ref out, so it is reported as rewritten.
 */
export async function gatherAncestry(repo: RepoHandle, baseline: Snapshot, currentRefs: DiffRef[], currentBaseOid: string | null): Promise<Ancestry> {
  const safe = async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch {
      return undefined;
    }
  };
  // Commits added when `from` is an ancestor of `to`; false when rewritten; null when missing.
  const advancedBy = async (from: string, to: string): Promise<number | false | null> => {
    const ancestor = await isAncestor(repo, from, to);
    return ancestor === true ? countCommits(repo, [`${from}..${to}`]) : ancestor;
  };

  const changed = new Map<string, number | false | null>();
  const deletedMerged = new Set<string>();
  const present = new Set(currentRefs.map((r) => r.refName));
  await Promise.all([
    ...changedRefs(baseline, currentRefs).map(async ({ ref, from, to }) => {
      const fact = await safe(() => advancedBy(from, to));
      if (fact !== undefined) changed.set(ref, fact);
    }),
    ...baseline.refs
      .filter((r) => currentBaseOid && !present.has(r.refName))
      .map(async (r) => {
        if (currentBaseOid && (await safe(() => isAncestor(repo, r.oid, currentBaseOid)))) deletedMerged.add(r.refName);
      }),
  ]);

  const baseFrom = baseline.scan.defaultComparisonOid;
  if (!baseFrom || !currentBaseOid || baseFrom === currentBaseOid) return { changed, deletedMerged };
  const progress = await safe(() => advancedBy(baseFrom, currentBaseOid));
  return { changed, deletedMerged, defaultBranchAdvancedBy: typeof progress === 'number' ? progress : null };
}

export async function recordScan(input: RecordScanInput): Promise<RecordScanResult> {
  const persist = input.persist ?? true;
  if (persist && !input.config.scan.record) {
    return { session: { status: 'no-baseline', notes: ['Scan recording disabled by configuration.'] } };
  }
  const home = input.home ?? resolveHome();
  let db;
  try {
    db = await openDatabase({ home, ...(input.onWarn ? { onWarn: input.onWarn } : {}) });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    input.onWarn?.(message);
    return { session: unavailable(`Session storage unavailable: ${message}`) };
  }

  try {
    const now = input.report.generatedAt;
    const originUrl = input.report.remotes.find((r) => r.name === 'origin')?.url ?? input.report.remotes[0]?.url ?? null;
    const repoRow = upsertRepository(db.db, {
      commonDir: input.report.repository.commonDir,
      displayName: input.report.repository.name,
      originUrlHash: hashOriginUrl(originUrl),
      now,
    });
    const worktreeRow = upsertWorktree(db.db, {
      repositoryId: repoRow.id,
      path: input.report.repository.root,
      isMain: !input.report.repository.isLinkedWorktree,
      now,
    });
    const sessionRow = persist
      ? resolveSession(db.db, {
          repositoryId: repoRow.id,
          worktreeId: worktreeRow.id,
          source: input.sessionSource,
          externalId: input.externalSessionId ?? null,
          now,
        })
      : null;

    const baselineScan = selectBaselineScan(db.db, {
      worktreeId: worktreeRow.id,
      repositoryId: repoRow.id,
      currentSessionId: sessionRow?.id ?? null,
      trigger: input.trigger,
      ...(input.baselineScanId ? { scanId: input.baselineScanId } : {}),
      ...(input.baselineSessionId ? { sessionId: input.baselineSessionId } : {}),
    });
    const baseline = baselineScan ? getScanSnapshot(db.db, baselineScan.id) : null;

    const cmpRef = input.report.defaultBranch.comparisonRef;
    const defaultComparisonOid = cmpRef ? await resolveCommit(input.repo, cmpRef).catch(() => null) : null;
    const snapshot = buildScanSnapshot({
      report: input.report,
      ...(input.remoteRefs ? { remoteRefs: input.remoteRefs } : {}),
      defaultComparisonOid,
      recordPaths: input.config.storage.recordPaths,
      maxFiles: input.config.workingTree.maxFiles,
    });

    let scanId: string | undefined;
    if (persist && sessionRow) {
      scanId = insertScan(db.db, {
        sessionId: sessionRow.id,
        worktreeId: worktreeRow.id,
        trigger: input.trigger,
        report: input.report,
        refs: snapshot.refs,
        paths: snapshot.paths,
        findings: input.report.findings,
        defaultComparisonOid: snapshot.defaultComparisonOid,
      }).id;
    }

    const pathsAvailable = Boolean(input.config.storage.recordPaths && baseline && baselineRecordedPaths(baseline));
    const session = computeSessionSection({
      baseline,
      current: input.report,
      currentRefs: snapshot.refs,
      ...(baseline ? { ancestry: await gatherAncestry(input.repo, baseline, snapshot.refs, snapshot.defaultComparisonOid) } : {}),
      pathsAvailable,
      currentDefaultComparisonOid: snapshot.defaultComparisonOid,
      clockSkew: baseline ? baseline.scan.startedAt > input.report.generatedAt : false,
    });

    if (scanId) {
      // Retention never fails the scan: a pruning error only costs disk space (FR-035).
      try {
        pruneScans(db.db, {
          retentionDays: input.config.storage.retentionDays,
          maxScansPerWorktree: input.config.storage.maxScansPerWorktree,
          keepScanIds: baseline ? [scanId, baseline.scan.id] : [scanId],
        });
      } catch (error) {
        input.onWarn?.(`retention skipped: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const withCurrent = sessionRow
      ? { ...session, current: { sessionId: sessionRow.id, source: sessionRow.source } }
      : session;
    return { ...(scanId ? { scanId } : {}), session: withCurrent };
  } catch (error) {
    // Invalid explicit baselines are usage errors and must reach the CLI (exit 2) unchanged.
    if (error instanceof RepoSenseError && error.code === 'E_INVALID_INPUT') throw error;
    const message = error instanceof Error ? error.message : String(error);
    input.onWarn?.(message);
    return { session: unavailable(`Session storage unavailable: ${message}`) };
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

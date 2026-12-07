import { resolveHome } from '../config/config.js';
import type { EffectiveConfig } from '../schemas/config.js';
import { RepoSenseError } from '../schemas/errors.js';
import type { ScanReport, SessionSection } from '../schemas/report.js';
import { openDatabase } from '../storage/db.js';
import {
  getScanSnapshot,
  hashOriginUrl,
  insertScan,
  resolveSession,
  selectBaselineScan,
  upsertRepository,
  upsertWorktree,
  type ScanTrigger,
  type SessionSource,
} from '../storage/store.js';
import { computeSessionSection } from './diff.js';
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
  /** OID of defaultBranch.comparisonRef in the current repo state (optional but improves diff). */
  defaultComparisonOid?: string | null;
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

    const snapshot = buildScanSnapshot({
      report: input.report,
      ...(input.remoteRefs ? { remoteRefs: input.remoteRefs } : {}),
      defaultComparisonOid: input.defaultComparisonOid ?? null,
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
      currentRefs: snapshot.refs.map((r) => ({ refName: r.refName, oid: r.oid })),
      pathsAvailable,
      currentDefaultComparisonOid: snapshot.defaultComparisonOid,
      clockSkew: baseline ? baseline.scan.startedAt > input.report.generatedAt : false,
    });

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

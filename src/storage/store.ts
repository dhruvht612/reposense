import type { SQLInputValue } from 'node:sqlite';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { RepoSenseError } from '../schemas/errors.js';
import type { Finding, ScanReport } from '../schemas/report.js';
import { newId, transaction, type DatabaseSync } from './db.js';

export type SessionSource = 'cli' | 'claude' | 'env' | 'dashboard';
export type ScanTrigger =
  | 'cli-scan'
  | 'cli-since-last-session'
  | 'claude-startup'
  | 'claude-resume'
  | 'claude-clear'
  | 'dashboard-scan';

export interface DbRepository {
  id: string;
  commonDir: string;
  commonDirKey: string;
  displayName: string;
  rootCommits: string | null;
  originUrlHash: string | null;
  createdAt: string;
  lastSeenAt: string;
}

export interface DbWorktree {
  id: string;
  repositoryId: string;
  path: string;
  pathKey: string;
  isMain: number;
  createdAt: string;
  lastSeenAt: string;
}

export interface DbSession {
  id: string;
  repositoryId: string;
  worktreeId: string;
  source: SessionSource;
  externalId: string | null;
  startedAt: string;
  lastActivityAt: string;
}

export interface DbScan {
  id: string;
  sessionId: string;
  worktreeId: string;
  trigger: ScanTrigger;
  startedAt: string;
  durationMs: number;
  complete: number;
  toolVersion: string;
  reportSchemaVersion: string;
  headBranch: string | null;
  headOid: string | null;
  headDetached: number;
  defaultBranch: string | null;
  defaultComparisonRef: string | null;
  defaultComparisonOid: string | null;
  operation: string;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number | null;
  conflictedCount: number;
  lastFetchAt: string | null;
  branchesSkipped: number;
}

export interface DbScanRef {
  scanId: string;
  refName: string;
  oid: string;
  upstreamRef: string | null;
  upstreamState: 'tracking' | 'none' | 'gone' | null;
  upstreamAhead: number | null;
  upstreamBehind: number | null;
  baseAhead: number | null;
  baseBehind: number | null;
  mergedIntoDefault: number | null;
  tipCommittedAt: string | null;
}

export interface DbScanPath {
  scanId: string;
  path: string;
  category: 'staged' | 'unstaged' | 'untracked' | 'conflicted';
}

export interface Snapshot {
  scan: DbScan;
  refs: DbScanRef[];
  paths: DbScanPath[];
}

/** Normalizes a path for identity comparison (DATA_MODEL.md 3). */
export function normalizePathKey(p: string): string {
  const normalized = path.normalize(p);
  return process.platform === 'win32' || process.platform === 'darwin' ? normalized.toLowerCase() : normalized;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function hashOriginUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  // URL should already be credential-free; hash normalized value.
  const normalized = url.trim();
  if (!normalized) return null;
  return createHash('sha256').update(normalized).digest('hex');
}

/**
 * SQLite returns rows keyed by column name (snake_case, DATA_MODEL.md) while the Db* types are
 * camelCase. Every read goes through one()/many() so callers never see raw rows.
 */
function camel<T>(row: unknown): T {
  return Object.fromEntries(
    Object.entries(row as Record<string, unknown>).map(([k, v]) => [k.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase()), v]),
  ) as T;
}

function one<T>(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): T | undefined {
  const row: unknown = db.prepare(sql).get(...params);
  return row === undefined ? undefined : camel<T>(row);
}

function many<T>(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): T[] {
  return (db.prepare(sql).all(...params) as unknown[]).map((row) => camel<T>(row));
}

/**
 * Binds a row object to named parameters. node:sqlite rejects keys with no matching parameter
 * (ADR-0007), so every object passed here must carry exactly the statement's columns.
 */
function named(row: object): Record<string, SQLInputValue> {
  return row as Record<string, SQLInputValue>;
}

function asBool(v: boolean): number {
  return v ? 1 : 0;
}

export function upsertRepository(
  db: DatabaseSync,
  input: { commonDir: string; displayName: string; rootCommits?: string[] | null; originUrlHash?: string | null; now?: string },
): DbRepository {
  const now = input.now ?? nowIso();
  const commonDirKey = normalizePathKey(input.commonDir);
  const existing = one<DbRepository>(db, 'SELECT * FROM repositories WHERE common_dir_key = ?', commonDirKey);
  if (existing) {
    db.prepare(
      `UPDATE repositories SET common_dir = ?, display_name = ?, root_commits = COALESCE(?, root_commits), origin_url_hash = COALESCE(?, origin_url_hash), last_seen_at = ? WHERE id = ?`,
    ).run(
      input.commonDir,
      input.displayName,
      input.rootCommits ? JSON.stringify(input.rootCommits.slice(0, 5)) : null,
      input.originUrlHash ?? null,
      now,
      existing.id,
    );
    return one<DbRepository>(db, 'SELECT * FROM repositories WHERE id = ?', existing.id) ?? existing;
  }
  const row: DbRepository = {
    id: newId(),
    commonDir: input.commonDir,
    commonDirKey,
    displayName: input.displayName,
    rootCommits: input.rootCommits?.length ? JSON.stringify(input.rootCommits.slice(0, 5)) : null,
    originUrlHash: input.originUrlHash ?? null,
    createdAt: now,
    lastSeenAt: now,
  };
  db.prepare(
    `INSERT INTO repositories (id, common_dir, common_dir_key, display_name, root_commits, origin_url_hash, created_at, last_seen_at)
     VALUES (@id, @commonDir, @commonDirKey, @displayName, @rootCommits, @originUrlHash, @createdAt, @lastSeenAt)`,
  ).run(named(row));
  return row;
}

export function upsertWorktree(
  db: DatabaseSync,
  input: { repositoryId: string; path: string; isMain: boolean; now?: string },
): DbWorktree {
  const now = input.now ?? nowIso();
  const pathKey = normalizePathKey(input.path);
  const existing = one<DbWorktree>(db, 'SELECT * FROM worktrees WHERE repository_id = ? AND path_key = ?', input.repositoryId, pathKey);
  if (existing) {
    db.prepare('UPDATE worktrees SET path = ?, is_main = ?, last_seen_at = ? WHERE id = ?').run(
      input.path,
      asBool(input.isMain),
      now,
      existing.id,
    );
    return one<DbWorktree>(db, 'SELECT * FROM worktrees WHERE id = ?', existing.id) ?? existing;
  }
  const row: DbWorktree = {
    id: newId(),
    repositoryId: input.repositoryId,
    path: input.path,
    pathKey,
    isMain: asBool(input.isMain),
    createdAt: now,
    lastSeenAt: now,
  };
  db.prepare(
    `INSERT INTO worktrees (id, repository_id, path, path_key, is_main, created_at, last_seen_at)
     VALUES (@id, @repositoryId, @path, @pathKey, @isMain, @createdAt, @lastSeenAt)`,
  ).run(named(row));
  return row;
}

export function resolveSession(
  db: DatabaseSync,
  input: { repositoryId: string; worktreeId: string; source: SessionSource; externalId?: string | null; now?: string },
): DbSession {
  const now = input.now ?? nowIso();
  const externalId = input.externalId?.trim() || null;
  if (externalId) {
    // Session ID is stored as opaque string (max 200 chars, control chars rejected).
    if (externalId.length > 200 || /[\x00-\x1f\x7f]/.test(externalId)) {
      throw new RepoSenseError('E_INVALID_INPUT', 'session id contains invalid characters', { hint: 'use at most 200 characters and no control characters' });
    }
    const existing = one<DbSession>(db, 'SELECT * FROM sessions WHERE worktree_id = ? AND external_id = ?', input.worktreeId, externalId);
    if (existing) {
      db.prepare('UPDATE sessions SET last_activity_at = ?, source = ? WHERE id = ?').run(now, input.source, existing.id);
      return one<DbSession>(db, 'SELECT * FROM sessions WHERE id = ?', existing.id) ?? existing;
    }
    const row: DbSession = {
      id: newId(),
      repositoryId: input.repositoryId,
      worktreeId: input.worktreeId,
      source: input.source,
      externalId,
      startedAt: now,
      lastActivityAt: now,
    };
    db.prepare(
      `INSERT INTO sessions (id, repository_id, worktree_id, source, external_id, started_at, last_activity_at)
       VALUES (@id, @repositoryId, @worktreeId, @source, @externalId, @startedAt, @lastActivityAt)`,
    ).run(named(row));
    return row;
  }
  // Plain CLI: one-scan session.
  const row: DbSession = {
    id: newId(),
    repositoryId: input.repositoryId,
    worktreeId: input.worktreeId,
    source: input.source,
    externalId: null,
    startedAt: now,
    lastActivityAt: now,
  };
  db.prepare(
    `INSERT INTO sessions (id, repository_id, worktree_id, source, external_id, started_at, last_activity_at)
     VALUES (@id, @repositoryId, @worktreeId, @source, @externalId, @startedAt, @lastActivityAt)`,
  ).run(named(row));
  return row;
}

export interface InsertScanInput {
  sessionId: string;
  worktreeId: string;
  trigger: ScanTrigger;
  report: ScanReport;
  refs: DbScanRef[];
  paths?: DbScanPath[];
  findings?: Finding[];
  defaultComparisonOid?: string | null;
}

export function insertScan(db: DatabaseSync, input: InsertScanInput): DbScan {
  const scan: DbScan = {
    id: newId(),
    sessionId: input.sessionId,
    worktreeId: input.worktreeId,
    trigger: input.trigger,
    startedAt: input.report.generatedAt,
    durationMs: input.report.durationMs,
    complete: asBool(input.report.complete),
    toolVersion: input.report.tool.version,
    reportSchemaVersion: input.report.schemaVersion,
    headBranch: input.report.head.branch,
    headOid: input.report.head.oid,
    headDetached: asBool(input.report.head.detached),
    defaultBranch: input.report.defaultBranch.name,
    defaultComparisonRef: input.report.defaultBranch.comparisonRef,
    defaultComparisonOid: input.defaultComparisonOid ?? null,
    operation: input.report.operation.state,
    stagedCount: input.report.workingTree.counts.staged,
    unstagedCount: input.report.workingTree.counts.unstaged,
    untrackedCount: input.report.workingTree.untrackedScanned ? input.report.workingTree.counts.untracked : null,
    conflictedCount: input.report.workingTree.counts.conflicted,
    lastFetchAt: input.report.remoteFreshness.lastFetchAt,
    branchesSkipped: input.report.branchesSkipped,
  };

  return transaction(db, () => {
    db.prepare(
      `INSERT INTO scans (
        id, session_id, worktree_id, trigger, started_at, duration_ms, complete, tool_version, report_schema_version,
        head_branch, head_oid, head_detached, default_branch, default_comparison_ref, default_comparison_oid,
        operation, staged_count, unstaged_count, untracked_count, conflicted_count, last_fetch_at, branches_skipped
      ) VALUES (
        @id, @sessionId, @worktreeId, @trigger, @startedAt, @durationMs, @complete, @toolVersion, @reportSchemaVersion,
        @headBranch, @headOid, @headDetached, @defaultBranch, @defaultComparisonRef, @defaultComparisonOid,
        @operation, @stagedCount, @unstagedCount, @untrackedCount, @conflictedCount, @lastFetchAt, @branchesSkipped
      )`,
    ).run(named(scan));

    if (input.refs.length > 0) {
      const stmt = db.prepare(
        `INSERT OR REPLACE INTO scan_refs (
          scan_id, ref_name, oid, upstream_ref, upstream_state, upstream_ahead, upstream_behind,
          base_ahead, base_behind, merged_into_default, tip_committed_at
        ) VALUES (@scanId, @refName, @oid, @upstreamRef, @upstreamState, @upstreamAhead, @upstreamBehind, @baseAhead, @baseBehind, @mergedIntoDefault, @tipCommittedAt)`,
      );
      for (const ref of input.refs) stmt.run(named({ ...ref, scanId: scan.id }));
    }

    if (input.paths && input.paths.length > 0) {
      const stmt = db.prepare(
        `INSERT OR REPLACE INTO scan_paths (scan_id, path, category) VALUES (@scanId, @path, @category)`,
      );
      for (const p of input.paths) stmt.run(named({ ...p, scanId: scan.id }));
    }

    const findings = input.findings ?? input.report.findings;
    if (findings.length > 0) {
      const stmt = db.prepare(
        `INSERT INTO findings (scan_id, code, severity, subject, message) VALUES (?, ?, ?, ?, ?)`,
      );
      for (const f of findings) {
        stmt.run(scan.id, f.code, f.severity, f.subject.name, f.message);
      }
    }

    db.prepare('UPDATE sessions SET last_activity_at = ? WHERE id = ?').run(scan.startedAt, scan.sessionId);
    return scan;
  });
}

export function getScanById(db: DatabaseSync, scanId: string): DbScan | null {
  return one<DbScan>(db, 'SELECT * FROM scans WHERE id = ?', scanId) ?? null;
}

export function getScanSnapshot(db: DatabaseSync, scanId: string): Snapshot | null {
  const scan = getScanById(db, scanId);
  if (!scan) return null;
  const refs = many<DbScanRef>(db, 'SELECT * FROM scan_refs WHERE scan_id = ? ORDER BY ref_name', scanId);
  const paths = many<DbScanPath>(db, 'SELECT * FROM scan_paths WHERE scan_id = ? ORDER BY category, path', scanId);
  return { scan, refs, paths };
}

export interface BaselineOptions {
  worktreeId: string;
  repositoryId: string;
  currentSessionId?: string | null;
  trigger: ScanTrigger;
  scanId?: string;
  sessionId?: string;
}

/**
 * Selects baseline scan per SESSION_TRACKING.md 4.
 * Returns null when no baseline exists.
 */
export function selectBaselineScan(db: DatabaseSync, options: BaselineOptions): DbScan | null {
  if (options.scanId) {
    const scan = getScanById(db, options.scanId);
    if (!scan) {
      throw new RepoSenseError('E_INVALID_INPUT', `unknown scan id '${options.scanId}'`, {
        hint: 'omit --scan to use the latest recorded scan, or pass an id shown by a recorded scan',
      });
    }
    // Must belong to the same repository as the worktree; easiest is to ensure worktree matches repo.
    const worktree = one<{ repositoryId: string }>(db, 'SELECT repository_id FROM worktrees WHERE id = ?', scan.worktreeId);
    if (!worktree || worktree.repositoryId !== options.repositoryId) {
      throw new RepoSenseError('E_INVALID_INPUT', `scan '${options.scanId}' does not belong to this repository`);
    }
    return scan;
  }
  if (options.sessionId) {
    const row = one<DbScan>(
      db,
      `SELECT * FROM scans WHERE session_id = ? AND worktree_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1`,
      options.sessionId,
      options.worktreeId,
    );
    if (!row) {
      throw new RepoSenseError('E_INVALID_INPUT', `no scans found for session '${options.sessionId}'`, {
        hint: 'omit --session to use the latest recorded scan for this worktree',
      });
    }
    return row;
  }

  const currentSessionId = options.currentSessionId ?? null;
  if (currentSessionId && options.trigger === 'claude-resume') {
    const sameSession = one<DbScan>(db, `SELECT * FROM scans WHERE session_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1`, currentSessionId);
    if (sameSession) return sameSession;
  }

  if (currentSessionId) {
    const row = one<DbScan>(
      db,
      `SELECT * FROM scans WHERE worktree_id = ? AND session_id != ? ORDER BY started_at DESC, rowid DESC LIMIT 1`,
      options.worktreeId,
      currentSessionId,
    );
    return row ?? null;
  }

  const row = one<DbScan>(db, `SELECT * FROM scans WHERE worktree_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1`, options.worktreeId);
  return row ?? null;
}

export function listScansForWorktree(
  db: DatabaseSync,
  worktreeId: string,
  limit = 50,
): DbScan[] {
  return many<DbScan>(db, `SELECT * FROM scans WHERE worktree_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?`, worktreeId, limit);
}

export function listSessionsForWorktree(
  db: DatabaseSync,
  worktreeId: string,
  limit = 50,
): DbSession[] {
  return many<DbSession>(db, `SELECT * FROM sessions WHERE worktree_id = ? ORDER BY last_activity_at DESC, rowid DESC LIMIT ?`, worktreeId, limit);
}

export function getRepositoryByCommonDir(db: DatabaseSync, commonDir: string): DbRepository | null {
  return one<DbRepository>(db, 'SELECT * FROM repositories WHERE common_dir_key = ?', normalizePathKey(commonDir)) ?? null;
}

export interface PruneOptions {
  retentionDays: number;
  maxScansPerWorktree: number;
  /** Scans that must survive this run: the current scan and the baseline it was compared with. */
  keepScanIds: string[];
  now?: Date;
}

/**
 * Retention (FR-035, DATA_MODEL.md §8): drop scans older than `retentionDays` and beyond the
 * newest `maxScansPerWorktree` per worktree, but never the kept scans or the newest scan of a
 * resumable session (one with an external id: Claude or REPOSENSE_SESSION_ID) active within the
 * window. Plain CLI scans are one-scan sessions that are never resumed; protecting them would
 * disable the per-worktree cap. Child rows go by ON DELETE CASCADE. Returns scans deleted.
 */
export function pruneScans(db: DatabaseSync, options: PruneOptions): number {
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - options.retentionDays * 86_400_000).toISOString();
  const params = { cutoff, max: options.maxScansPerWorktree, keep: JSON.stringify(options.keepScanIds) };
  const deleted = transaction(db, () => {
    const result = db
      .prepare(
        `DELETE FROM scans
         WHERE id NOT IN (SELECT value FROM json_each(@keep))
           AND id NOT IN (
             SELECT (SELECT s.id FROM scans s WHERE s.session_id = se.id ORDER BY s.started_at DESC, s.rowid DESC LIMIT 1)
             FROM sessions se WHERE se.external_id IS NOT NULL AND se.last_activity_at >= @cutoff)
           AND (started_at < @cutoff OR id IN (
             SELECT id FROM (
               SELECT id, ROW_NUMBER() OVER (PARTITION BY worktree_id ORDER BY started_at DESC, rowid DESC) AS rn FROM scans)
             WHERE rn > @max))`,
      )
      .run(params);
    db.exec('DELETE FROM sessions WHERE id NOT IN (SELECT session_id FROM scans)');
    db.prepare(
      `DELETE FROM worktrees WHERE last_seen_at < @cutoff
         AND id NOT IN (SELECT worktree_id FROM scans) AND id NOT IN (SELECT worktree_id FROM sessions)`,
    ).run({ cutoff });
    db.exec('DELETE FROM repositories WHERE id NOT IN (SELECT repository_id FROM worktrees)');
    return Number(result.changes);
  });
  if (deleted > 0) db.exec('PRAGMA optimize');
  return deleted;
}

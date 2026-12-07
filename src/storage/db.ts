import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { rename } from 'node:fs/promises';
import path from 'node:path';
import { ensureHome } from '../config/config.js';
import { RepoSenseError } from '../schemas/errors.js';
import { migrations } from './migrations/index.js';

export type { DatabaseSync };

export interface StorageDb {
  db: DatabaseSync;
  path: string;
  close(): void;
}

export interface OpenDbOptions {
  home: string;
  onWarn?: (message: string) => void;
}

const PRAGMAS = [
  'PRAGMA journal_mode = WAL;',
  'PRAGMA synchronous = NORMAL;',
  'PRAGMA foreign_keys = ON;',
  'PRAGMA busy_timeout = 2000;',
] as const;

const LATEST_VERSION = Math.max(0, ...migrations.map((m) => m.version));

const SQLITE_WARNING = 'SQLite is an experimental feature';

let sqliteModule: Promise<typeof import('node:sqlite')> | undefined;

/**
 * ADR-0007: node:sqlite prints an ExperimentalWarning once per process when it loads. Filter only
 * that warning, only while loading, so CLI stderr stays clean and every other warning still shows.
 * A static import would load the module before any of our code runs, hence the dynamic import.
 */
function loadSqlite(): Promise<typeof import('node:sqlite')> {
  sqliteModule ??= (async () => {
    const original = process.emitWarning;
    process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
      const message = typeof warning === 'string' ? warning : warning.message;
      if (message.startsWith(SQLITE_WARNING)) return;
      (original as (...args: unknown[]) => void).call(process, warning, ...rest);
    }) as typeof process.emitWarning;
    try {
      return await import('node:sqlite');
    } finally {
      process.emitWarning = original;
    }
  })();
  return sqliteModule;
}

export function dbPath(home: string): string {
  return path.join(home, 'reposense.db');
}

/** node:sqlite has no transaction helper (ADR-0007); the callback must be synchronous. */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function userVersion(db: DatabaseSync): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
}

function tableExists(db: DatabaseSync, name: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) as { name: string } | undefined;
  return row?.name === name;
}

function tooNew(version: number): RepoSenseError {
  return new RepoSenseError(
    'E_STORAGE_UNAVAILABLE',
    `database schema version ${version} is newer than supported ${LATEST_VERSION}`,
    {
      hint: 'upgrade RepoSense or use a different REPOSENSE_HOME',
    },
  );
}

function runMigrations(db: DatabaseSync): void {
  const applied = new Set<number>();
  if (tableExists(db, 'schema_migrations')) {
    const rows = db
      .prepare('SELECT version FROM schema_migrations ORDER BY version')
      .all() as Array<{ version: number }>;
    for (const row of rows) applied.add(row.version);
  } else {
    // Fresh DB or pre-migration DB. If user_version is newer than we know, reject.
    const uv = userVersion(db);
    if (uv > LATEST_VERSION) throw tooNew(uv);
  }

  for (const v of applied) {
    if (v > LATEST_VERSION) throw tooNew(v);
  }

  const pending = migrations
    .filter((m) => !applied.has(m.version))
    .sort((a, b) => a.version - b.version);
  if (pending.length === 0) {
    // Ensure user_version is set even if migrations were applied previously.
    if (userVersion(db) < LATEST_VERSION) db.exec(`PRAGMA user_version = ${LATEST_VERSION}`);
    return;
  }

  const now = new Date().toISOString();
  transaction(db, () => {
    for (const m of pending) {
      db.exec(m.up);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        m.version,
        m.name,
        now,
      );
    }
    db.exec(`PRAGMA user_version = ${LATEST_VERSION}`);
  });
}

async function quarantineCorrupt(file: string, onWarn?: (message: string) => void): Promise<void> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const suffix = `.corrupt-${stamp}`;
  const candidates = [file, `${file}-wal`, `${file}-shm`];
  for (const candidate of candidates) {
    try {
      await rename(candidate, `${candidate}${suffix}`);
    } catch {
      // ignore missing sidecar files
    }
  }
  onWarn?.(`RepoSense storage was corrupt and was reset: ${file}${suffix}`);
}

function openOnce(sqlite: typeof import('node:sqlite'), file: string): DatabaseSync {
  const db = new sqlite.DatabaseSync(file);
  try {
    for (const pragma of PRAGMAS) db.exec(pragma);
    runMigrations(db);
    return db;
  } catch (error) {
    try {
      db.close();
    } catch {
      // ignore close error
    }
    throw error;
  }
}

function unavailable(error: unknown): RepoSenseError {
  const message = error instanceof Error ? error.message : String(error);
  return new RepoSenseError('E_STORAGE_UNAVAILABLE', `failed to open storage: ${message}`, {
    cause: error,
    hint: 'check permissions for REPOSENSE_HOME or delete the database file to reset local history',
  });
}

export async function openDatabase(options: OpenDbOptions): Promise<StorageDb> {
  let sqlite: typeof import('node:sqlite');
  try {
    sqlite = await loadSqlite();
  } catch (error) {
    // Node without node:sqlite: analysis still runs, storage reports unavailable (OQ-07).
    throw unavailable(error);
  }
  await ensureHome(options.home);
  const file = dbPath(options.home);
  try {
    const db = openOnce(sqlite, file);
    return { db, path: file, close: () => db.close() };
  } catch (error) {
    if (error instanceof RepoSenseError) throw error;
    // Corrupt/unreadable DB: quarantine and recreate once.
    try {
      await quarantineCorrupt(file, options.onWarn);
      const db = openOnce(sqlite, file);
      return { db, path: file, close: () => db.close() };
    } catch (retryError) {
      if (retryError instanceof RepoSenseError) throw retryError;
      throw unavailable(retryError);
    }
  }
}

export function newId(): string {
  return randomUUID();
}

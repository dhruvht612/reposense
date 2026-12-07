import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { rename } from 'node:fs/promises';
import path from 'node:path';
import { ensureHome } from '../config/config.js';
import { RepoSenseError } from '../schemas/errors.js';
import { migrations } from './migrations/index.js';

export interface StorageDb {
  db: Database.Database;
  path: string;
  close(): void;
}

export interface OpenDbOptions {
  home: string;
  onWarn?: (message: string) => void;
}

const PRAGMAS = [
  "PRAGMA journal_mode = WAL;",
  "PRAGMA synchronous = NORMAL;",
  "PRAGMA foreign_keys = ON;",
  "PRAGMA busy_timeout = 2000;",
] as const;

const LATEST_VERSION = Math.max(0, ...migrations.map((m) => m.version));

export function dbPath(home: string): string {
  return path.join(home, 'reposense.db');
}

function applyPragmas(db: Database.Database): void {
  for (const pragma of PRAGMAS) {
    db.exec(pragma);
  }
}

function tableExists(db: Database.Database, name: string): boolean {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as
    | { name: string }
    | undefined;
  return row?.name === name;
}

function runMigrations(db: Database.Database): void {
  const hasMigrationsTable = tableExists(db, 'schema_migrations');
  const applied = new Set<number>();
  if (hasMigrationsTable) {
    const rows = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: number }>;
    for (const row of rows) applied.add(row.version);
  } else {
    // Fresh DB or pre-migration DB. If user_version is newer than we know, reject.
    const uv = db.pragma('user_version', { simple: true }) as number;
    if (uv > LATEST_VERSION) {
      throw new RepoSenseError('E_STORAGE_UNAVAILABLE', `database schema version ${uv} is newer than supported ${LATEST_VERSION}`, {
        hint: 'upgrade RepoSense or use a different REPOSENSE_HOME',
      });
    }
  }

  // If any applied version is newer than we support, reject.
  for (const v of applied) {
    if (v > LATEST_VERSION) {
      throw new RepoSenseError('E_STORAGE_UNAVAILABLE', `database schema version ${v} is newer than supported ${LATEST_VERSION}`, {
        hint: 'upgrade RepoSense or use a different REPOSENSE_HOME',
      });
    }
  }

  const pending = migrations.filter((m) => !applied.has(m.version)).sort((a, b) => a.version - b.version);
  if (pending.length === 0) {
    // Ensure user_version is set even if migrations were applied previously.
    const uv = db.pragma('user_version', { simple: true }) as number;
    if (uv < LATEST_VERSION) db.pragma(`user_version = ${LATEST_VERSION}`);
    return;
  }

  const now = new Date().toISOString();
  const migrate = db.transaction(() => {
    for (const m of pending) {
      db.exec(m.up);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(m.version, m.name, now);
    }
    db.pragma(`user_version = ${LATEST_VERSION}`);
  });
  migrate();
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

function openOnce(file: string): Database.Database {
  const db = new Database(file);
  try {
    applyPragmas(db);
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

export async function openDatabase(options: OpenDbOptions): Promise<StorageDb> {
  await ensureHome(options.home);
  const file = dbPath(options.home);
  try {
    const db = openOnce(file);
    return { db, path: file, close: () => db.close() };
  } catch (error) {
    if (error instanceof RepoSenseError) throw error;
    // Corrupt/unreadable DB: quarantine and recreate once.
    try {
      await quarantineCorrupt(file, options.onWarn);
      const db = openOnce(file);
      return { db, path: file, close: () => db.close() };
    } catch (retryError) {
      if (retryError instanceof RepoSenseError) throw retryError;
      const message = retryError instanceof Error ? retryError.message : String(retryError);
      throw new RepoSenseError('E_STORAGE_UNAVAILABLE', `failed to open storage: ${message}`, {
        cause: retryError,
        hint: 'check permissions for REPOSENSE_HOME or delete the database file to reset local history',
      });
    }
  }
}

export function newId(): string {
  return randomUUID();
}

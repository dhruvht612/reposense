// Storage adapter on node:sqlite (ADR-0007; DATA_MODEL.md §5, §9; FR-030, FR-034).
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dbPath, openDatabase, transaction } from '../../src/storage/db.js';
import { migrations } from '../../src/storage/migrations/index.js';

let home: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'reposense-storage-'));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('openDatabase (ADR-0007)', () => {
  it('creates the schema, WAL mode and user_version on a fresh home', async () => {
    const store = await openDatabase({ home });
    try {
      const uv = (store.db.prepare('PRAGMA user_version').get() as { user_version: number })
        .user_version;
      expect(uv).toBe(Math.max(...migrations.map((m) => m.version)));
      const mode = (store.db.prepare('PRAGMA journal_mode').get() as { journal_mode: string })
        .journal_mode;
      expect(mode).toBe('wal');
      const tables = (
        store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
          name: string;
        }>
      ).map((r) => r.name);
      expect(tables).toEqual(
        expect.arrayContaining([
          'repositories',
          'worktrees',
          'sessions',
          'scans',
          'scan_refs',
          'scan_paths',
          'findings',
        ]),
      );
    } finally {
      store.close();
    }
  });

  it('reopens an existing database without re-running migrations', async () => {
    (await openDatabase({ home })).close();
    const store = await openDatabase({ home });
    try {
      const n = (
        store.db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number }
      ).n;
      expect(n).toBe(migrations.length);
    } finally {
      store.close();
    }
  });

  it('quarantines a corrupt database file and starts fresh (FR-034)', async () => {
    await writeFile(
      dbPath(home),
      'this is not a sqlite database, just some bytes long enough to fail the header check',
    );
    const warnings: string[] = [];
    const store = await openDatabase({ home, onWarn: (m) => warnings.push(m) });
    store.close();
    expect(warnings).toHaveLength(1);
    expect((await readdir(home)).some((f) => f.startsWith('reposense.db.corrupt-'))).toBe(true);
  });

  it('rejects a database whose schema is newer than supported', async () => {
    const store = await openDatabase({ home });
    store.db.exec(
      "INSERT INTO schema_migrations (version, name, applied_at) VALUES (999, 'future', 'x')",
    );
    store.close();
    await expect(openDatabase({ home })).rejects.toMatchObject({ code: 'E_STORAGE_UNAVAILABLE' });
  });
});

describe('transaction', () => {
  it('commits on success and rolls back when the callback throws', async () => {
    const store = await openDatabase({ home });
    try {
      store.db.exec('CREATE TABLE t (v INTEGER)');
      transaction(store.db, () => store.db.exec('INSERT INTO t VALUES (1)'));
      expect(() =>
        transaction(store.db, () => {
          store.db.exec('INSERT INTO t VALUES (2)');
          throw new Error('boom');
        }),
      ).toThrow('boom');
      const rows = store.db.prepare('SELECT v FROM t').all() as Array<{ v: number }>;
      expect(rows.map((r) => r.v)).toEqual([1]);
    } finally {
      store.close();
    }
  });
});

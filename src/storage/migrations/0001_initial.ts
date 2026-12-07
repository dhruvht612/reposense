export interface Migration {
  version: number;
  name: string;
  up: string;
}

export const migration0001: Migration = {
  version: 1,
  name: '0001_initial',
  up: `
CREATE TABLE schema_migrations (
  version     INTEGER PRIMARY KEY,
  name        TEXT    NOT NULL,
  applied_at  TEXT    NOT NULL
);

CREATE TABLE repositories (
  id               TEXT PRIMARY KEY,
  common_dir       TEXT NOT NULL,            -- canonical path (identity key)
  common_dir_key   TEXT NOT NULL UNIQUE,     -- normalized for comparison (case-folded where needed)
  display_name     TEXT NOT NULL,
  root_commits     TEXT,                     -- JSON array of up to 5 IDs; NULL for empty repositories
  origin_url_hash  TEXT,                     -- SHA-256 hex of credential-free origin URL; NULL if none
  created_at       TEXT NOT NULL,
  last_seen_at     TEXT NOT NULL
);

CREATE TABLE worktrees (
  id             TEXT PRIMARY KEY,
  repository_id  TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  path           TEXT NOT NULL,
  path_key       TEXT NOT NULL,              -- normalized for comparison
  is_main        INTEGER NOT NULL CHECK (is_main IN (0, 1)),
  created_at     TEXT NOT NULL,
  last_seen_at   TEXT NOT NULL,
  UNIQUE (repository_id, path_key)
);

CREATE TABLE sessions (
  id                TEXT PRIMARY KEY,
  repository_id     TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  worktree_id       TEXT NOT NULL REFERENCES worktrees(id) ON DELETE CASCADE,
  source            TEXT NOT NULL CHECK (source IN ('cli', 'claude', 'env', 'dashboard')),
  external_id       TEXT,                    -- Claude session_id or REPOSENSE_SESSION_ID; NULL for cli
  started_at        TEXT NOT NULL,
  last_activity_at  TEXT NOT NULL
);

CREATE UNIQUE INDEX ux_sessions_external
  ON sessions (worktree_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX ix_sessions_worktree_activity ON sessions (worktree_id, last_activity_at DESC);

CREATE TABLE scans (
  id                     TEXT PRIMARY KEY,
  session_id             TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  worktree_id            TEXT NOT NULL REFERENCES worktrees(id) ON DELETE CASCADE,
  trigger                TEXT NOT NULL CHECK (trigger IN
                           ('cli-scan', 'cli-since-last-session',
                            'claude-startup', 'claude-resume', 'claude-clear',
                            'dashboard-scan')),
  started_at             TEXT NOT NULL,
  duration_ms            INTEGER NOT NULL CHECK (duration_ms >= 0),
  complete               INTEGER NOT NULL CHECK (complete IN (0, 1)),
  tool_version           TEXT NOT NULL,
  report_schema_version  TEXT NOT NULL,
  head_branch            TEXT,               -- NULL when detached
  head_oid               TEXT,               -- NULL when unborn
  head_detached          INTEGER NOT NULL CHECK (head_detached IN (0, 1)),
  default_branch         TEXT,
  default_comparison_ref TEXT,
  default_comparison_oid TEXT,
  operation              TEXT NOT NULL DEFAULT 'none',
  staged_count           INTEGER NOT NULL DEFAULT 0,
  unstaged_count         INTEGER NOT NULL DEFAULT 0,
  untracked_count        INTEGER,            -- NULL when untracked scanning disabled
  conflicted_count       INTEGER NOT NULL DEFAULT 0,
  last_fetch_at          TEXT,
  branches_skipped       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX ix_scans_worktree_started ON scans (worktree_id, started_at DESC);
CREATE INDEX ix_scans_session_started  ON scans (session_id, started_at DESC);

CREATE TABLE scan_refs (
  scan_id              TEXT NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  ref_name             TEXT NOT NULL,        -- full ref: refs/heads/x or refs/remotes/origin/x
  oid                  TEXT NOT NULL,
  upstream_ref         TEXT,
  upstream_state       TEXT CHECK (upstream_state IN ('tracking', 'none', 'gone')),
  upstream_ahead       INTEGER,
  upstream_behind      INTEGER,
  base_ahead           INTEGER,
  base_behind          INTEGER,
  merged_into_default  INTEGER CHECK (merged_into_default IN (0, 1)),
  tip_committed_at     TEXT,
  PRIMARY KEY (scan_id, ref_name)
) WITHOUT ROWID;

CREATE TABLE scan_paths (
  scan_id  TEXT NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  path     TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('staged', 'unstaged', 'untracked', 'conflicted')),
  PRIMARY KEY (scan_id, category, path)
) WITHOUT ROWID;

CREATE TABLE findings (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id   TEXT NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  code      TEXT NOT NULL,
  severity  TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
  subject   TEXT,                            -- e.g. branch name
  message   TEXT NOT NULL                    -- redacted
);
CREATE INDEX ix_findings_scan ON findings (scan_id);
CREATE INDEX ix_findings_code ON findings (code);
`.trim(),
};

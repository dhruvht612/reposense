# RepoSense — Data Model

| Field | Value |
|---|---|
| Status | Approved baseline for MVP. Nothing described here is implemented yet. |
| Report schema version | `1.0` |
| Storage schema version | `1` (initial migration) |
| Last updated | 2026-12-06 |
| Related | [ARCHITECTURE.md §8](ARCHITECTURE.md#8-storage-architecture) · [docs/SESSION_TRACKING.md](docs/SESSION_TRACKING.md) · [SECURITY.md §9](SECURITY.md#9-sqlite-data-protection-and-file-permissions) · [TECHNICAL_SPEC.md §12](TECHNICAL_SPEC.md#12-output-formats-and-schemas) |

## 1. Overview

RepoSense has two data models:

1. **The report model** — in-memory, validated with Zod, rendered to terminal/JSON/Markdown/Claude formats. It is the public contract (`schemaVersion`).
2. **The storage model** — a compact SQLite snapshot of each recorded scan, used only to compute "since last session" differences. It is private to RepoSense and versioned separately.

The storage model holds **references into Git** (ref names and object IDs), not copies of Git data. Details such as commit subjects are read from Git at comparison time ([ADR-0002](docs/decisions/0002-git-cli-as-source-of-truth.md)).

## 2. Data Minimization Principles

| Stored | Not stored |
|---|---|
| Canonical paths of the repository's common Git dir and worktree roots | File contents, diffs, patches |
| Ref names and object IDs (local branches, remote-tracking branches) | Commit messages (read live from Git when needed) |
| HEAD branch/ID, detached/unborn flags | Author or committer emails |
| Counts: staged, unstaged, untracked, conflicted | Author names |
| Dirty file paths, capped (optional: `storage.recordPaths`) | Remote URLs (only a hash of the credential-free URL) |
| Upstream/base ahead/behind counts and flags per ref | Environment variables, config values |
| Finding codes, severities and redacted messages | Claude transcripts or prompts |
| Claude session ID (opaque identifier) | Anything from outside the repository |

## 3. Repository Identity

Repository identity determines which stored scans belong to "the same repository". This is partly unresolved ([DECISIONS.md, OQ-04](DECISIONS.md#open-technical-questions)); the MVP approach is **Provisional**:

| Concept | Identity key | Source |
|---|---|---|
| Repository | Canonical absolute path of the **common** Git directory | `realpath(git rev-parse --git-common-dir)` |
| Worktree | Canonical absolute path of the worktree root, scoped to the repository | `realpath(git rev-parse --show-toplevel)` |

Canonicalization: `fs.realpath.native`; on Windows the drive letter is upper-cased and comparison is case-insensitive; on macOS comparison is case-insensitive; on Linux case-sensitive.

Consequences:

- All worktrees of one repository share one repository identity, so branch history is shared and per-worktree baselines remain separate.
- Moving or re-cloning a repository creates a new identity. A fingerprint (`root_commits`: sorted IDs of root commits reachable from the default branch, capped at 5; plus a SHA-256 of the normalized, credential-free `origin` URL) is stored to allow **Future** re-linking; the MVP does not re-link automatically.
- The same repository seen through WSL (`/mnt/c/...`) and Windows (`C:\...`) gets two identities (OQ-06).

## 4. Domain Model

Types are defined as Zod schemas in `src/schemas/` and exported as TypeScript types. Field names below are the JSON names.

### 4.1 Repository metadata

| Field | Type | Notes |
|---|---|---|
| `id` | string (UUID) or `null` | Storage ID; `null` when storage is unavailable or `--no-record`. |
| `name` | string | Basename of the main worktree root. |
| `root` | string | Absolute canonical path of the current worktree root. |
| `gitDir` | string | Absolute path of this worktree's Git dir. |
| `commonDir` | string | Absolute path of the common Git dir. |
| `isLinkedWorktree` | boolean | `gitDir !== commonDir`. |
| `gitVersion` | string | e.g. `2.47.1`. |
| `shallow` | boolean | Shallow clone (counts may be incomplete). |

### 4.2 HEAD

| Field | Type | Notes |
|---|---|---|
| `branch` | string \| null | Short name; `null` when detached. |
| `oid` | string \| null | Full object ID; `null` when unborn. |
| `detached` | boolean | |
| `unborn` | boolean | No commits yet on the current branch. |
| `upstream` | `UpstreamInfo` \| null | See 4.4. |

### 4.3 Default branch

| Field | Type | Notes |
|---|---|---|
| `name` | string \| null | e.g. `main`; `null` when unknown. |
| `localRef` | string \| null | `refs/heads/main` if it exists. |
| `comparisonRef` | string \| null | Ref used as **base ref** for branch comparisons (usually `refs/remotes/origin/main`). |
| `source` | enum | `config`, `remote-head`, `conventional-name`, `init-default-branch`, `unknown`. |
| `confidence` | enum | `high`, `medium`, `low`, `none`. |

Detection rules: [docs/BRANCH_ANALYSIS.md §3](docs/BRANCH_ANALYSIS.md#3-default-branch-detection).

### 4.4 Branch information

```ts
interface SyncInfo {
  ahead: number;            // commits in the branch not in the other ref
  behind: number;           // commits in the other ref not in the branch
  status: 'synchronized' | 'ahead' | 'behind' | 'diverged' | 'unrelated';
}

interface UpstreamInfo {
  state: 'tracking' | 'none' | 'gone';
  name: string | null;      // e.g. "origin/feature/auth"
  ref: string | null;       // e.g. "refs/remotes/origin/feature/auth"
  sync: SyncInfo | null;    // null unless state === 'tracking'
}

interface BranchInfo {
  name: string;             // short name
  ref: string;              // refs/heads/<name>
  oid: string;
  isCurrent: boolean;
  checkedOutIn: string | null;   // worktree root path if checked out in another worktree
  tipCommittedAt: string;        // ISO-8601 UTC
  ageDays: number;
  upstream: UpstreamInfo;
  base: { ref: string; sync: SyncInfo } | null;   // null when default branch unknown or branch is the base itself
  stale: boolean;
  mergedIntoDefault: boolean | null;              // null when default branch unknown
}
```

Status semantics: [docs/BRANCH_ANALYSIS.md §4](docs/BRANCH_ANALYSIS.md#4-synchronization-states).

### 4.5 Commit metadata

| Field | Type | Notes |
|---|---|---|
| `oid` | string | Full ID. |
| `shortOid` | string | 7+ characters, as Git abbreviates. |
| `subject` | string | Sanitized, redacted, max 200 chars in JSON (120 in Claude format). |
| `authorName` | string | Sanitized. Never email. |
| `authoredAt` | string | ISO-8601 UTC. |
| `committedAt` | string | ISO-8601 UTC. |
| `isMerge` | boolean | Parent count > 1. |
| `branches` | string[] | Only with `history --all`; up to 5. |
| `files` | `FileChange[]` | Only with `--stat`. |

### 4.6 File change and working-tree state

```ts
interface FileChange {
  path: string;                    // worktree-relative, '/'-separated
  previousPath?: string;           // renames/copies
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'type-changed' | 'unmerged';
  insertions: number | null;       // null for binary files
  deletions: number | null;
}

interface WorkingTreeState {
  clean: boolean;
  counts: { staged: number; unstaged: number; untracked: number; conflicted: number;
            deleted: number; renamed: number };
  staged: FileChange[];            // capped at workingTree.maxFiles
  unstaged: FileChange[];
  untracked: string[];             // [] when untracked scanning is disabled
  conflicted: string[];
  untrackedScanned: boolean;
  lineStats: { staged: { insertions: number; deletions: number };
               unstaged: { insertions: number; deletions: number } };
  truncated: boolean;
}

interface OperationState {
  state: 'none' | 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect';
  detail: string | null;           // e.g. "rebase-merge (interactive)", "step 3/7" when determinable
}
```

### 4.7 Remote metadata and freshness

```ts
interface RemoteInfo {
  name: string;
  url: string | null;              // credential-free, null if no URL configured
}

interface RemoteFreshness {
  lastFetchAt: string | null;      // from FETCH_HEAD mtime
  ageHours: number | null;
  state: 'fresh' | 'aging' | 'stale' | 'unknown';
  basis: 'FETCH_HEAD';             // future: 'reflog'
}
```

Freshness semantics: [docs/BRANCH_ANALYSIS.md §8](docs/BRANCH_ANALYSIS.md#8-remote-synchronization-freshness).

### 4.8 Worktree

```ts
interface WorktreeInfo {
  path: string;
  branch: string | null;           // null if detached
  oid: string | null;
  isCurrent: boolean;
  isMain: boolean;
  locked: boolean;
  prunable: boolean;               // Git reports the worktree directory is missing
}
```

## 5. Scans, Sessions and SQLite Schema

Definitions of *session* and *baseline* are in [docs/SESSION_TRACKING.md](docs/SESSION_TRACKING.md).

### 5.1 Entity relationships

```mermaid
erDiagram
    repositories ||--o{ worktrees : has
    repositories ||--o{ sessions : has
    worktrees ||--o{ sessions : "scoped to"
    sessions ||--o{ scans : contains
    worktrees ||--o{ scans : "taken in"
    scans ||--o{ scan_refs : records
    scans ||--o{ scan_paths : records
    scans ||--o{ findings : records
```

### 5.2 Table definitions (migration `0001_initial`)

All timestamps are ISO-8601 UTC text (`2026-12-06T10:15:00.000Z`), which sorts lexicographically. IDs are UUID v4 text generated with `crypto.randomUUID()` unless noted.

```sql
PRAGMA foreign_keys = ON;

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
```

Notes:

- `scan_refs` stores local branches and remote-tracking branches that were analyzed (both are needed to say "origin/main advanced by 6 commits"). Tags are not stored in the MVP.
- `scan_paths` rows are written only when `storage.recordPaths` is `true`, capped at `workingTree.maxFiles` per category.
- `dashboard` sessions and `dashboard-scan` triggers come from the local dashboard: one session per server run ([ADR-0006](docs/decisions/0006-local-web-dashboard.md)).
- Hook `compact` events do not create scans (see [docs/SESSION_TRACKING.md §3](docs/SESSION_TRACKING.md#3-session-identification)), so `claude-compact` is not a valid trigger.
- Connection pragmas: `journal_mode=WAL`, `synchronous=NORMAL`, `foreign_keys=ON`, `busy_timeout=2000`.

## 6. Report Structures

Every JSON report has a common envelope; command-specific sections are present only for the commands that produce them.

| Field | Present for | Description |
|---|---|---|
| `schemaVersion` | all | `"1.0"` |
| `tool` | all | `{ "name": "reposense", "version": "0.1.0" }` |
| `command` | all | `scan`, `status`, `branches`, `compare`, `history`, `since-last-session` |
| `generatedAt`, `durationMs` | all | |
| `complete` | all | `false` if any analyzer failed or the deadline was hit |
| `scanErrors` | all | `[{ "analyzer", "code", "message" }]` |
| `repository`, `head` | all | 4.1, 4.2 |
| `scanId` | when recorded | UUID of the stored scan |
| `defaultBranch` | scan, branches, compare, since-last-session | 4.3 |
| `operation`, `workingTree` | scan, status | 4.6 |
| `worktrees` | scan, branches | 4.8 |
| `remotes`, `remoteFreshness` | scan, branches, compare | 4.7 |
| `branches`, `branchesAnalyzed`, `branchesSkipped` | scan, branches | 4.4 |
| `recentCommits` | scan | 4.5 |
| `changesAgainstDefault` | scan | merge base, files, totals |
| `comparison` | compare | see 6.2 |
| `history` | history | see 6.3 |
| `session` | scan (summary), since-last-session (full) | see 6.4 |
| `findings` | all except history | §7 |

### 6.1 `reposense scan --json` (abridged)

```json
{
  "schemaVersion": "1.0",
  "tool": { "name": "reposense", "version": "0.1.0" },
  "command": "scan",
  "generatedAt": "2026-12-06T10:15:00.412Z",
  "durationMs": 412,
  "complete": true,
  "scanErrors": [],
  "scanId": "8d3c2f0e-6a1b-4c55-9d7e-1f2a3b4c5d6e",
  "repository": {
    "id": "0b6f5a52-2c8e-4d0e-a6a9-33d1c8e1f7a0",
    "name": "acme-app",
    "root": "C:\\src\\acme-app",
    "gitDir": "C:\\src\\acme-app\\.git",
    "commonDir": "C:\\src\\acme-app\\.git",
    "isLinkedWorktree": false,
    "gitVersion": "2.47.1",
    "shallow": false
  },
  "head": {
    "branch": "feature/auth",
    "oid": "3f2a9c1e5b7d4a6f8c0e2b4d6f8a0c2e4b6d8f0a",
    "detached": false,
    "unborn": false,
    "upstream": {
      "state": "tracking",
      "name": "origin/feature/auth",
      "ref": "refs/remotes/origin/feature/auth",
      "sync": { "ahead": 2, "behind": 0, "status": "ahead" }
    }
  },
  "defaultBranch": {
    "name": "main",
    "localRef": "refs/heads/main",
    "comparisonRef": "refs/remotes/origin/main",
    "source": "remote-head",
    "confidence": "high"
  },
  "operation": { "state": "none", "detail": null },
  "workingTree": {
    "clean": false,
    "counts": { "staged": 1, "unstaged": 3, "untracked": 2, "conflicted": 0, "deleted": 0, "renamed": 0 },
    "staged": [{ "path": "src/auth/middleware.ts", "status": "modified", "insertions": 12, "deletions": 4 }],
    "unstaged": [
      { "path": "src/auth/token.ts", "status": "modified", "insertions": 8, "deletions": 1 },
      { "path": "src/api/validate.ts", "status": "modified", "insertions": 3, "deletions": 3 },
      { "path": "README.md", "status": "modified", "insertions": 1, "deletions": 0 }
    ],
    "untracked": ["notes.txt", "src/auth/session.ts"],
    "conflicted": [],
    "untrackedScanned": true,
    "lineStats": { "staged": { "insertions": 12, "deletions": 4 }, "unstaged": { "insertions": 12, "deletions": 4 } },
    "truncated": false
  },
  "worktrees": [
    { "path": "C:\\src\\acme-app", "branch": "feature/auth", "oid": "3f2a9c1e5b7d4a6f8c0e2b4d6f8a0c2e4b6d8f0a", "isCurrent": true, "isMain": true, "locked": false, "prunable": false },
    { "path": "C:\\src\\acme-dash", "branch": "feature/dashboard", "oid": "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678", "isCurrent": false, "isMain": false, "locked": false, "prunable": false }
  ],
  "remotes": [{ "name": "origin", "url": "https://github.com/acme/acme-app.git" }],
  "remoteFreshness": { "lastFetchAt": "2026-12-03T08:02:11.000Z", "ageHours": 74.2, "state": "aging", "basis": "FETCH_HEAD" },
  "branchesAnalyzed": 5,
  "branchesSkipped": 0,
  "branches": [
    {
      "name": "feature/auth",
      "ref": "refs/heads/feature/auth",
      "oid": "3f2a9c1e5b7d4a6f8c0e2b4d6f8a0c2e4b6d8f0a",
      "isCurrent": true,
      "checkedOutIn": null,
      "tipCommittedAt": "2026-12-05T16:40:00.000Z",
      "ageDays": 0,
      "upstream": {
        "state": "tracking",
        "name": "origin/feature/auth",
        "ref": "refs/remotes/origin/feature/auth",
        "sync": { "ahead": 2, "behind": 0, "status": "ahead" }
      },
      "base": { "ref": "refs/remotes/origin/main", "sync": { "ahead": 4, "behind": 6, "status": "diverged" } },
      "stale": false,
      "mergedIntoDefault": false
    },
    {
      "name": "experiment/ai",
      "ref": "refs/heads/experiment/ai",
      "oid": "77aa00bb11cc22dd33ee44ff5566778899aabbcc",
      "isCurrent": false,
      "checkedOutIn": null,
      "tipCommittedAt": "2026-10-26T09:00:00.000Z",
      "ageDays": 41,
      "upstream": { "state": "gone", "name": "origin/experiment/ai", "ref": "refs/remotes/origin/experiment/ai", "sync": null },
      "base": { "ref": "refs/remotes/origin/main", "sync": { "ahead": 0, "behind": 8, "status": "behind" } },
      "stale": true,
      "mergedIntoDefault": true
    }
  ],
  "recentCommits": [
    {
      "oid": "3f2a9c1e5b7d4a6f8c0e2b4d6f8a0c2e4b6d8f0a",
      "shortOid": "3f2a9c1",
      "subject": "Refactor authentication middleware",
      "authorName": "Priya S.",
      "authoredAt": "2026-12-05T16:38:12.000Z",
      "committedAt": "2026-12-05T16:40:00.000Z",
      "isMerge": false
    }
  ],
  "changesAgainstDefault": {
    "baseRef": "refs/remotes/origin/main",
    "mergeBase": "5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f",
    "files": [
      { "path": "src/auth/middleware.ts", "status": "modified", "insertions": 40, "deletions": 12 },
      { "path": "src/auth/token.ts", "status": "added", "insertions": 85, "deletions": 0 }
    ],
    "totals": { "files": 2, "insertions": 125, "deletions": 12 },
    "truncated": false
  },
  "session": {
    "status": "compared",
    "baseline": { "scanId": "c0ffee00-1111-4222-8333-444455556666", "recordedAt": "2026-12-04T17:42:05.000Z" },
    "summary": { "refsAdvanced": 1, "refsAdded": 1, "refsDeleted": 0, "refsRewritten": 0, "newlyMerged": ["feature/billing"] }
  },
  "findings": [
    {
      "code": "BRANCH_BEHIND_DEFAULT",
      "severity": "warning",
      "subject": { "type": "branch", "name": "feature/auth" },
      "message": "feature/auth is 6 commits behind origin/main (and 4 ahead).",
      "data": { "ahead": 4, "behind": 6, "baseRef": "refs/remotes/origin/main" },
      "suggestion": { "kind": "inspect", "command": "reposense compare main" }
    },
    {
      "code": "REMOTE_REFS_AGING",
      "severity": "info",
      "subject": { "type": "repository", "name": "acme-app" },
      "message": "Remote-tracking refs were last updated 3 days ago; remote comparisons may be out of date.",
      "data": { "lastFetchAt": "2026-12-03T08:02:11.000Z" },
      "suggestion": { "kind": "user-action", "command": "git fetch", "description": "Refresh remote-tracking refs if you want current remote data." }
    }
  ]
}
```

### 6.2 `comparison` section (`reposense compare main --json`)

```json
{
  "comparison": {
    "base": { "input": "main", "ref": "refs/remotes/origin/main", "oid": "9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b" },
    "head": { "input": "HEAD", "ref": "refs/heads/feature/auth", "oid": "3f2a9c1e5b7d4a6f8c0e2b4d6f8a0c2e4b6d8f0a" },
    "sync": { "ahead": 4, "behind": 6, "status": "diverged" },
    "mergeBase": "5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f",
    "headOnlyCommits": { "items": [], "total": 4, "truncated": false },
    "baseOnlyCommits": { "items": [], "total": 6, "truncated": false },
    "files": [],
    "totals": { "files": 2, "insertions": 125, "deletions": 12 },
    "remoteFreshness": { "lastFetchAt": "2026-12-03T08:02:11.000Z", "ageHours": 74.2, "state": "aging", "basis": "FETCH_HEAD" }
  }
}
```

(`items` arrays contain commit objects as in 4.5; abbreviated here.)

### 6.3 `history` section

```json
{
  "history": {
    "ref": "HEAD",
    "all": false,
    "since": "2026-11-29T10:15:00.000Z",
    "until": null,
    "commits": [],
    "total": 14,
    "truncated": false
  }
}
```

### 6.4 `session` section (`reposense since-last-session --json`)

```json
{
  "session": {
    "status": "compared",
    "current": { "sessionId": "1d2e3f40-5a6b-4c7d-8e9f-0a1b2c3d4e5f", "source": "claude" },
    "baseline": {
      "scanId": "c0ffee00-1111-4222-8333-444455556666",
      "sessionId": "aa11bb22-cc33-4d44-8e55-ff6677889900",
      "recordedAt": "2026-12-04T17:42:05.000Z",
      "toolVersion": "0.1.0"
    },
    "head": {
      "before": { "branch": "feature/auth", "oid": "1111111111111111111111111111111111111111" },
      "after": { "branch": "feature/auth", "oid": "3f2a9c1e5b7d4a6f8c0e2b4d6f8a0c2e4b6d8f0a" },
      "changed": true
    },
    "refs": {
      "added": [{ "ref": "refs/heads/fix/token-refresh", "oid": "abcdefabcdefabcdefabcdefabcdefabcdefabcd" }],
      "deleted": [],
      "advanced": [
        { "ref": "refs/remotes/origin/main", "from": "2222222222222222222222222222222222222222", "to": "9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b", "newCommits": 6 }
      ],
      "rewritten": []
    },
    "newlyMerged": ["feature/billing"],
    "defaultBranchAdvancedBy": 6,
    "workingTree": {
      "before": { "staged": 0, "unstaged": 1, "untracked": 0, "conflicted": 0 },
      "after": { "staged": 1, "unstaged": 3, "untracked": 2, "conflicted": 0 },
      "newlyDirty": ["notes.txt", "src/api/validate.ts", "src/auth/middleware.ts", "src/auth/session.ts", "src/auth/token.ts"],
      "newlyClean": ["docs/setup.md"],
      "pathsAvailable": true
    },
    "fetchedSinceBaseline": true,
    "notes": []
  }
}
```

`status` values: `compared`, `no-baseline`, `unavailable` (storage error). For `rewritten` entries, `newCommits` is `null` and a note is added when the baseline object no longer exists.

## 7. Risk Findings

Finding codes are stable public identifiers: never renamed, never reused. Severity may be tuned between minor versions.

| Code | Severity | Raised when | Suggestion |
|---|---|---|---|
| `OPERATION_IN_PROGRESS` | critical | Merge, rebase, cherry-pick, revert or bisect in progress. | `git status` |
| `MERGE_CONFLICTS` | critical | Conflicted paths exist. | `git status` |
| `DETACHED_HEAD` | warning | HEAD is detached (and no operation in progress). | `git log -1` |
| `UNBORN_BRANCH` | info | Repository/branch has no commits. | — |
| `WORKING_TREE_DIRTY` | warning | Staged or unstaged changes exist. | `reposense status` |
| `UNTRACKED_FILES` | info | Untracked files exist. | `reposense status` |
| `CURRENT_BEHIND_UPSTREAM` | warning | Current branch behind its upstream (ahead = 0). | user action: `git pull` (your decision) |
| `CURRENT_DIVERGED_UPSTREAM` | warning | Current branch ahead and behind its upstream. | `git log --oneline --left-right HEAD...@{upstream}` |
| `CURRENT_AHEAD_UPSTREAM` | info | Current branch has unpushed commits. | `git log --oneline @{upstream}..HEAD` |
| `BRANCH_BEHIND_DEFAULT` | warning (current) / info (others, aggregated) | Branch is behind the base ref (status `behind` or `diverged`). | `reposense compare main` |
| `BRANCH_UNRELATED` | warning | No merge base with the base ref. | — |
| `NO_UPSTREAM` | info | Current branch has no upstream and has commits not on the base ref. | — |
| `UPSTREAM_GONE` | warning (current) / info (others, aggregated) | Configured upstream ref no longer exists locally. | `reposense branches` |
| `STALE_BRANCH` | info (aggregated) | Tip older than `staleDays`. | `reposense branches --sort recent` |
| `BRANCH_CHECKED_OUT_ELSEWHERE` | info | A branch (e.g. the default branch, or one the user may switch to) is checked out in another worktree. | `git worktree list` |
| `LOCAL_DEFAULT_BEHIND_REMOTE` | info | Local default branch is behind its remote-tracking ref. | — |
| `DEFAULT_BRANCH_UNKNOWN` | warning | No default-branch strategy succeeded. | configure `defaultBranch` |
| `NO_REMOTES` | info | Repository has no remotes. | — |
| `REMOTE_REFS_AGING` | info | Freshness `aging`. | user action: `git fetch` |
| `REMOTE_REFS_STALE` | warning | Freshness `stale`. | user action: `git fetch` |
| `REMOTE_FRESHNESS_UNKNOWN` | info | Remotes exist but no fetch time is determinable. | user action: `git fetch` |
| `SHALLOW_REPOSITORY` | info | Shallow clone; counts may be incomplete. | — |
| `FILE_OVERLAP` (MVP-should) | warning | Files changed on the current branch are also changed on other local branches or dirty in other worktrees. | `reposense compare <branch>` |
| `BRANCHES_TRUNCATED` | info | More branches than `maxBranches`. | `--max-branches` |
| `HISTORY_REWRITTEN` | warning | A ref was rewritten (non-fast-forward) since the baseline. | `reposense since-last-session` |
| `SCAN_INCOMPLETE` | warning | Any analyzer failed or deadline reached. | `reposense scan --verbose` |
| `SESSION_STORAGE_UNAVAILABLE` | info | Database could not be used. | see [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) |

Suggestions of kind `user-action` are state-changing commands the user may choose to run; RepoSense never runs them (UX-008).

## 8. Retention Policy

Applied after each recorded scan, in the same process, as one transaction:

1. Delete scans older than `storage.retentionDays` (default 90).
2. For each worktree, keep at most `storage.maxScansPerWorktree` (default 200) most recent scans.
3. **Never delete** the scan currently used as a baseline in this run, nor the most recent scan of each session with an `external_id` (Claude, `REPOSENSE_SESSION_ID`, or a dashboard run) that was active in the last `retentionDays`. *Clarified 2026-12-07:* plain CLI scans each create a one-scan session that is never resumed, so protecting every session would switch off the per-worktree cap in rule 2.
4. Delete sessions with no remaining scans; delete worktrees whose `last_seen_at` is older than `retentionDays` and have no scans; delete repositories with no worktrees.
5. Child rows (`scan_refs`, `scan_paths`, `findings`) are removed by `ON DELETE CASCADE`.
6. Run `PRAGMA optimize` after pruning; run `VACUUM` at most once per 7 days (tracked in a `meta` key in a future migration, or skipped in the MVP).

Expected size: a scan with 50 branches + 50 remote refs and 200 paths is ≈ 25–40 KB; 200 scans per worktree ≈ 5–8 MB worst case.

## 9. Migration Strategy

- Migrations are TypeScript modules in `src/storage/migrations/`, named `NNNN_description.ts`, each exporting `{ version, name, up(db) }`. Applied in order, each inside a transaction, recorded in `schema_migrations` and `PRAGMA user_version`.
- **Forward-only.** No down migrations. A migration must not drop user-relevant data without a decision record.
- **Before migrating** an existing database to a new version, copy it to `<home>/backups/reposense-v<old>-<timestamp>.db` (keep the last 3).
- **Newer database than code** (`user_version` > highest known): do not read or write it; skip session features for the run and emit `SESSION_STORAGE_UNAVAILABLE` with a hint to upgrade RepoSense. Never downgrade.
- **Corrupt database** (`SQLITE_CORRUPT`, failed `PRAGMA quick_check` on open after a crash): rename to `reposense.db.corrupt-<timestamp>` and create a fresh database on the next recorded scan; inform via warning. Session history is lost; Git data is unaffected.
- **Concurrency:** migrations take an exclusive transaction (`BEGIN IMMEDIATE`); a second process waiting on `busy_timeout` re-checks `user_version` after acquiring the lock.
- **Testing:** each migration has a test that applies it to a fixture database from the previous version and validates the result ([TESTING.md §4.5](TESTING.md#45-session-tracking-tests)).
- Report `schemaVersion` and storage version are independent: changing the report does not require a storage migration unless stored data changes.

Open questions: [DECISIONS.md, OQ-07](DECISIONS.md#open-technical-questions).

## 10. Open Questions

- OQ-04 — repository identity across paths (Provisional approach in §3).
- OQ-07 — SQLite module availability (resolved by ADR-0007: `node:sqlite`) and migration details.
- OQ-12 — whether the base ref is the remote-tracking or the local default branch.

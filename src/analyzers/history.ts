// Commit history, range diffs and commit details (FR-015, FR-020 - FR-023). Only metadata and
// line counts are read: never patches or file contents (SEC-007).
import { LOG_FORMAT, mergeFileChanges, parseLog, parseNameStatusZ, parseNumstatZ, type RawCommit } from '../git/parsers.js';
import { RepoSenseError } from '../schemas/errors.js';
import type { Commit, FileChange } from '../schemas/report.js';
import { redact, sanitize, truncate } from '../schemas/text.js';
import type { RepoHandle } from './repository.js';

const NO_EXT = ['--no-ext-diff', '--no-textconv'];

function toIso(gitDate: string): string {
  const d = new Date(gitDate);
  return Number.isNaN(d.getTime()) ? gitDate : d.toISOString();
}

/** Converts a raw log record into the report's commit shape (sanitized, redacted, no email). */
export function toCommit(raw: RawCommit, options: { withFiles?: boolean; withStats?: boolean } = {}): Commit {
  const commit: Commit = {
    oid: raw.oid,
    shortOid: raw.shortOid,
    subject: truncate(redact(sanitize(raw.subject)), 200),
    authorName: truncate(sanitize(raw.authorName), 100),
    authoredAt: toIso(raw.authoredAt),
    committedAt: toIso(raw.committedAt),
    isMerge: raw.parents.length > 1,
  };
  if (options.withStats) {
    commit.stats = {
      files: raw.numstat.length,
      insertions: raw.numstat.reduce((n, f) => n + (f.insertions ?? 0), 0),
      deletions: raw.numstat.reduce((n, f) => n + (f.deletions ?? 0), 0),
    };
  }
  if (options.withFiles) {
    commit.files = raw.numstat.map((f) => {
      const change: FileChange = {
        path: f.path,
        status: f.previousPath !== undefined ? 'renamed' : 'modified',
        insertions: f.insertions,
        deletions: f.deletions,
      };
      if (f.previousPath !== undefined) change.previousPath = f.previousPath;
      return change;
    });
  }
  return commit;
}

export interface LogOptions {
  /** Explicit revisions (refs, oids or `a..b` ranges built from resolved oids). */
  revisions: string[];
  maxCount: number;
  since?: Date | null;
  until?: Date | null;
  numstat?: boolean;
  source?: boolean;
}

export async function readLog(repo: RepoHandle, options: LogOptions): Promise<RawCommit[]> {
  const args = ['log', '-z', LOG_FORMAT, `--max-count=${options.maxCount}`, ...NO_EXT];
  if (options.since) args.push(`--since=${options.since.toISOString()}`);
  if (options.until) args.push(`--until=${options.until.toISOString()}`);
  if (options.numstat) args.push('--numstat', '--find-renames');
  if (options.source) args.push('--source');
  args.push('--end-of-options', ...options.revisions);
  return parseLog(await repo.git.text(repo.root, args));
}

export async function countCommits(
  repo: RepoHandle,
  revisions: string[],
  window: { since?: Date | null; until?: Date | null } = {},
): Promise<number> {
  const args = ['rev-list', '--count'];
  if (window.since) args.push(`--since=${window.since.toISOString()}`);
  if (window.until) args.push(`--until=${window.until.toISOString()}`);
  const out = await repo.git.text(repo.root, [...args, '--end-of-options', ...revisions]);
  return Number(out.trim()) || 0;
}

/** Files changed between two commits (`a...b` = since their merge base when `threeDot`). */
export async function diffFiles(repo: RepoHandle, from: string, to: string, threeDot: boolean): Promise<FileChange[]> {
  const range = threeDot ? [`${from}...${to}`] : [from, to];
  const [names, stats] = await Promise.all([
    repo.git.text(repo.root, ['diff', '-z', '--name-status', '--find-renames', ...NO_EXT, '--end-of-options', ...range]),
    repo.git.text(repo.root, ['diff', '-z', '--numstat', '--find-renames', ...NO_EXT, '--end-of-options', ...range]),
  ]);
  return mergeFileChanges(parseNameStatusZ(names), parseNumstatZ(stats));
}

export function totalsOf(files: FileChange[]): { files: number; insertions: number; deletions: number } {
  return {
    files: files.length,
    insertions: files.reduce((n, f) => n + (f.insertions ?? 0), 0),
    deletions: files.reduce((n, f) => n + (f.deletions ?? 0), 0),
  };
}

/** One commit's metadata and changed files against its first parent (no diff text). */
export async function commitDetail(repo: RepoHandle, oid: string): Promise<{ commit: Commit; parents: string[]; files: FileChange[] }> {
  const exists = await repo.git.run(repo.root, ['cat-file', '-e', `${oid}^{commit}`]);
  if (exists.exitCode !== 0) throw new RepoSenseError('E_REF_NOT_FOUND', `unknown commit: ${oid}`, { hint: 'pass a full commit ID from `reposense history`' });
  const [raw] = await readLog(repo, { revisions: [oid], maxCount: 1 });
  if (!raw) throw new RepoSenseError('E_REF_NOT_FOUND', `unknown commit: ${oid}`, { hint: 'pass a full commit ID from `reposense history`' });
  let files: FileChange[];
  if (raw.parents.length > 0) {
    files = await diffFiles(repo, `${oid}^1`, oid, false);
  } else {
    // Root commit: `show` diffs against the empty tree.
    const [names, stats] = await Promise.all([
      repo.git.text(repo.root, ['show', '--format=', '-z', '--name-status', ...NO_EXT, '--end-of-options', oid]),
      repo.git.text(repo.root, ['show', '--format=', '-z', '--numstat', ...NO_EXT, '--end-of-options', oid]),
    ]);
    files = mergeFileChanges(parseNameStatusZ(names), parseNumstatZ(stats));
  }
  return { commit: toCommit(raw), parents: raw.parents, files };
}

const OID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/**
 * Whether `ancestor` is reachable from `descendant` (`git merge-base --is-ancestor`, exit 0 / 1).
 * Returns null when either commit is missing, e.g. garbage-collected after a rewrite or recorded
 * in another clone (SESSION_TRACKING.md §6-7, FR-034). Stored OIDs are validated first so a
 * tampered database cannot smuggle an option into the Git call.
 */
export async function isAncestor(repo: RepoHandle, ancestor: string, descendant: string): Promise<boolean | null> {
  if (!OID.test(ancestor) || !OID.test(descendant)) return null;
  const res = await repo.git.run(repo.root, ['merge-base', '--is-ancestor', '--end-of-options', ancestor, descendant]);
  return res.exitCode === 0 ? true : res.exitCode === 1 ? false : null;
}

/** Commit OID a ref points to, or null when it does not resolve to a commit. */
export async function resolveCommit(repo: RepoHandle, ref: string): Promise<string | null> {
  const res = await repo.git.run(repo.root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
  return res.exitCode === 0 ? res.stdout.toString('utf8').trim() || null : null;
}

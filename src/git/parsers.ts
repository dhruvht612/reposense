// Pure parsers for Git's machine-readable formats (TECHNICAL_SPEC.md §7.4). NUL-delimited formats
// are used wherever Git supports them. Parsers never throw on unexpected lines; they skip them.
import type { FileChange, FileStatus, SyncInfo } from '../schemas/report.js';

// ---------------------------------------------------------------------------------------------
// git status --porcelain=v2 -z --branch

export interface StatusEntry {
  kind: 'ordinary' | 'renamed' | 'unmerged' | 'untracked';
  /** Two-letter XY code: X = index (staged), Y = worktree (unstaged); "." = unmodified. */
  xy: string;
  path: string;
  origPath?: string;
}

export interface ParsedStatus {
  oid: string | null;
  branch: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  entries: StatusEntry[];
}

export function parseStatusV2(output: string): ParsedStatus {
  const result: ParsedStatus = { oid: null, branch: null, upstream: null, ahead: null, behind: null, entries: [] };
  const tokens = output.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? '';
    if (t.startsWith('# branch.oid ')) {
      const v = t.slice(13);
      result.oid = v === '(initial)' ? null : v;
    } else if (t.startsWith('# branch.head ')) {
      const v = t.slice(14);
      result.branch = v === '(detached)' ? null : v;
    } else if (t.startsWith('# branch.upstream ')) {
      result.upstream = t.slice(18);
    } else if (t.startsWith('# branch.ab ')) {
      const m = /^\+(\d+) -(\d+)$/.exec(t.slice(12));
      if (m) {
        result.ahead = Number(m[1]);
        result.behind = Number(m[2]);
      }
    } else if (t.startsWith('1 ')) {
      const m = /^1 (\S\S) (?:\S+ ){6}([\s\S]*)$/.exec(t);
      if (m) result.entries.push({ kind: 'ordinary', xy: m[1] ?? '..', path: m[2] ?? '' });
    } else if (t.startsWith('2 ')) {
      const m = /^2 (\S\S) (?:\S+ ){7}([\s\S]*)$/.exec(t);
      const origPath = tokens[++i] ?? '';
      if (m) result.entries.push({ kind: 'renamed', xy: m[1] ?? '..', path: m[2] ?? '', origPath });
    } else if (t.startsWith('u ')) {
      const m = /^u (\S\S) (?:\S+ ){8}([\s\S]*)$/.exec(t);
      if (m) result.entries.push({ kind: 'unmerged', xy: m[1] ?? 'UU', path: m[2] ?? '' });
    } else if (t.startsWith('? ')) {
      result.entries.push({ kind: 'untracked', xy: '??', path: t.slice(2) });
    }
  }
  return result;
}

const LETTER_STATUS: Record<string, FileStatus> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  T: 'type-changed',
  U: 'unmerged',
};

export function statusFromLetter(letter: string): FileStatus {
  return LETTER_STATUS[letter.charAt(0)] ?? 'modified';
}

// ---------------------------------------------------------------------------------------------
// git diff -z --numstat / --name-status

export interface NumstatEntry {
  path: string;
  previousPath?: string;
  insertions: number | null;
  deletions: number | null;
}

/** Parses NUL-terminated numstat records starting at tokens[start]; returns entries and next index. */
function readNumstat(tokens: string[], start: number, stopAt?: (t: string) => boolean): { entries: NumstatEntry[]; next: number } {
  const entries: NumstatEntry[] = [];
  let i = start;
  while (i < tokens.length) {
    const t = tokens[i] ?? '';
    if (stopAt?.(t)) break;
    const m = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(t);
    i++;
    if (!m) continue;
    const insertions = m[1] === '-' ? null : Number(m[1]);
    const deletions = m[2] === '-' ? null : Number(m[2]);
    if (m[3] === '') {
      const previousPath = tokens[i++] ?? '';
      const path = tokens[i++] ?? '';
      entries.push({ path, previousPath, insertions, deletions });
    } else {
      entries.push({ path: m[3] ?? '', insertions, deletions });
    }
  }
  return { entries, next: i };
}

export function parseNumstatZ(output: string): NumstatEntry[] {
  return readNumstat(output.split('\0'), 0).entries;
}

export interface NameStatusEntry {
  status: FileStatus;
  path: string;
  previousPath?: string;
}

export function parseNameStatusZ(output: string): NameStatusEntry[] {
  const tokens = output.split('\0');
  const entries: NameStatusEntry[] = [];
  let i = 0;
  while (i < tokens.length) {
    const code = tokens[i++] ?? '';
    if (!/^[ACDMRTUXB]\d*$/.test(code)) continue;
    if (code.startsWith('R') || code.startsWith('C')) {
      const previousPath = tokens[i++] ?? '';
      const path = tokens[i++] ?? '';
      entries.push({ status: statusFromLetter(code), path, previousPath });
    } else {
      entries.push({ status: statusFromLetter(code), path: tokens[i++] ?? '' });
    }
  }
  return entries;
}

/** Joins name-status (authoritative for status) with numstat (line counts). Sorted by path. */
export function mergeFileChanges(names: NameStatusEntry[], stats: NumstatEntry[]): FileChange[] {
  const byPath = new Map(stats.map((s) => [s.path, s]));
  return names
    .map((n) => {
      const s = byPath.get(n.path);
      const change: FileChange = {
        path: n.path,
        status: n.status,
        insertions: s ? s.insertions : null,
        deletions: s ? s.deletions : null,
      };
      if (n.previousPath !== undefined) change.previousPath = n.previousPath;
      return change;
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// ---------------------------------------------------------------------------------------------
// git log -z --format=%x1e<fields joined by %x1f> [--numstat]

export const LOG_FIELDS = ['%H', '%h', '%an', '%aI', '%cI', '%P', '%S', '%s'] as const;
export const LOG_FORMAT = `--format=%x1e${LOG_FIELDS.join('%x1f')}`;

export interface RawCommit {
  oid: string;
  shortOid: string;
  authorName: string;
  authoredAt: string;
  committedAt: string;
  parents: string[];
  source: string;
  subject: string;
  numstat: NumstatEntry[];
}

export function parseLog(output: string): RawCommit[] {
  const commits: RawCommit[] = [];
  for (const record of output.split('\x1e')) {
    if (record === '') continue;
    const headerEnd = record.indexOf('\0');
    const header = headerEnd === -1 ? record : record.slice(0, headerEnd);
    const fields = header.split('\x1f');
    if (fields.length < LOG_FIELDS.length) continue;
    const [oid = '', shortOid = '', authorName = '', authoredAt = '', committedAt = '', parents = '', source = ''] = fields;
    const subject = fields.slice(7).join(' ');
    const rest = headerEnd === -1 ? '' : record.slice(headerEnd + 1).replace(/^\n/, '');
    commits.push({
      oid,
      shortOid,
      authorName,
      authoredAt,
      committedAt,
      parents: parents === '' ? [] : parents.split(' '),
      source,
      subject,
      numstat: rest === '' ? [] : readNumstat(rest.split('\0'), 0).entries,
    });
  }
  return commits;
}

// ---------------------------------------------------------------------------------------------
// git for-each-ref with %00-separated fields, one ref per line

export function parseRefLines(output: string): string[][] {
  return output
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line !== '')
    .map((line) => line.split('\0'));
}

/** Interprets %(upstream:track,nobracket) (BRANCH_ANALYSIS.md §5.2). */
export function parseTrack(track: string): { gone: boolean; ahead: number; behind: number } {
  if (track === 'gone') return { gone: true, ahead: 0, behind: 0 };
  const ahead = /ahead (\d+)/.exec(track);
  const behind = /behind (\d+)/.exec(track);
  return { gone: false, ahead: ahead ? Number(ahead[1]) : 0, behind: behind ? Number(behind[1]) : 0 };
}

/** Classifies a comparison (BRANCH_ANALYSIS.md §4). */
export function syncFrom(ahead: number, behind: number, related = true): SyncInfo {
  if (!related) return { ahead, behind, status: 'unrelated' };
  const status = ahead === 0 && behind === 0 ? 'synchronized' : behind === 0 ? 'ahead' : ahead === 0 ? 'behind' : 'diverged';
  return { ahead, behind, status };
}

// ---------------------------------------------------------------------------------------------
// git worktree list --porcelain [-z]

export interface RawWorktree {
  path: string;
  oid: string | null;
  branchRef: string | null;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
}

export function parseWorktreeList(output: string, nulSeparated: boolean): RawWorktree[] {
  const lines = output.split(nulSeparated ? '\0' : '\n').map((l) => l.replace(/\r$/, ''));
  const result: RawWorktree[] = [];
  let current: RawWorktree | null = null;
  for (const line of lines) {
    if (line.startsWith('worktree ')) {
      current = { path: line.slice(9), oid: null, branchRef: null, bare: false, locked: false, prunable: false };
      result.push(current);
    } else if (!current) {
      continue;
    } else if (line.startsWith('HEAD ')) {
      current.oid = line.slice(5);
    } else if (line.startsWith('branch ')) {
      current.branchRef = line.slice(7);
    } else if (line === 'bare') {
      current.bare = true;
    } else if (line === 'locked' || line.startsWith('locked ')) {
      current.locked = true;
    } else if (line === 'prunable' || line.startsWith('prunable ')) {
      current.prunable = true;
    }
  }
  return result;
}

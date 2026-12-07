// Read-only guard snapshot (TESTING.md §4.6, AC-032). Captures SHA-256 plus mtime of every file
// under the Git directory/common directory and the working tree. Callers compare the snapshot
// before and after an analysis command; any difference is a read-only violation.
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, readlink } from 'node:fs/promises';
import path from 'node:path';

export interface FileState {
  hash: string;
  mtimeMs: number;
  size: number;
  type: 'file' | 'symlink' | 'other';
}

export interface Fingerprint {
  root: string;
  entries: Map<string, FileState>;
}

export interface FingerprintOptions {
  /** Override Git discovery (useful for linked worktrees). */
  gitDir?: string;
  commonDir?: string;
  /** Set false to fingerprint Git metadata only. */
  includeWorktree?: boolean;
}

function normalizeAbsolute(file: string): string {
  return path.resolve(file).split(path.sep).join('/');
}

async function hashFile(file: string): Promise<FileState | null> {
  try {
    const info = await lstat(file);
    if (info.isSymbolicLink()) {
      const target = await readlink(file);
      return {
        hash: createHash('sha256').update(`symlink:${target}`).digest('hex'),
        mtimeMs: info.mtimeMs,
        size: info.size,
        type: 'symlink',
      };
    }
    if (!info.isFile()) {
      return {
        hash: createHash('sha256').update(`other:${info.mode}`).digest('hex'),
        mtimeMs: info.mtimeMs,
        size: info.size,
        type: 'other',
      };
    }
    const contents = await readFile(file);
    return {
      hash: createHash('sha256').update(contents).digest('hex'),
      mtimeMs: info.mtimeMs,
      size: info.size,
      type: 'file',
    };
  } catch {
    return null;
  }
}

async function walk(root: string, skip: ReadonlySet<string>): Promise<string[]> {
  const files: string[] = [];
  const stack: string[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (skip.has(normalizeAbsolute(full))) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else {
        files.push(full);
      }
    }
  }
  return files;
}

/** Resolves the Git dir and common dir, including `.git` files used by linked worktrees. */
export async function resolveGitDirs(
  root: string,
): Promise<{ gitDir: string | null; commonDir: string | null }> {
  const dotGit = path.join(root, '.git');
  let info;
  try {
    info = await lstat(dotGit);
  } catch {
    return { gitDir: null, commonDir: null };
  }
  if (info.isDirectory()) return { gitDir: dotGit, commonDir: dotGit };
  if (!info.isFile()) return { gitDir: null, commonDir: null };

  const contents = await readFile(dotGit, 'utf8');
  const match = /^gitdir:\s*(.+?)\s*$/m.exec(contents);
  if (!match?.[1]) return { gitDir: null, commonDir: null };
  const gitDir = path.resolve(root, match[1]);
  let commonDir = gitDir;
  try {
    const common = (await readFile(path.join(gitDir, 'commondir'), 'utf8')).trim();
    if (common !== '') commonDir = path.resolve(gitDir, common);
  } catch {
    // no commondir file: this is a normal repository
  }
  return { gitDir, commonDir };
}

/** Takes a snapshot of Git metadata and working-tree files. */
export async function fingerprint(
  root: string,
  options: FingerprintOptions = {},
): Promise<Fingerprint> {
  const resolved = await resolveGitDirs(root);
  const gitDir = options.gitDir ?? resolved.gitDir;
  const commonDir = options.commonDir ?? resolved.commonDir;
  const entries = new Map<string, FileState>();

  const gitDirs = new Set<string>();
  if (gitDir) gitDirs.add(path.resolve(gitDir));
  if (commonDir) gitDirs.add(path.resolve(commonDir));
  for (const dir of gitDirs) {
    for (const file of await walk(dir, new Set())) {
      const state = await hashFile(file);
      if (state) entries.set(normalizeAbsolute(file), state);
    }
  }

  if (options.includeWorktree !== false) {
    // `.git` is either a directory already walked above or the file that points at the real
    // Git dir; it belongs to Git metadata, not the working tree.
    const skip = new Set([normalizeAbsolute(path.join(root, '.git'))]);
    for (const file of await walk(root, skip)) {
      const key = normalizeAbsolute(file);
      if (entries.has(key)) continue;
      const state = await hashFile(file);
      if (state) entries.set(key, state);
    }
  }

  return { root: path.resolve(root), entries };
}

function sameState(a: FileState, b: FileState): boolean {
  return a.hash === b.hash && a.mtimeMs === b.mtimeMs && a.size === b.size && a.type === b.type;
}

/** Returns the absolute paths that were added, removed or changed, sorted for determinism. */
export function diffFingerprints(before: Fingerprint, after: Fingerprint): string[] {
  const changed: string[] = [];
  for (const [file, state] of before.entries) {
    const next = after.entries.get(file);
    if (!next || !sameState(state, next)) changed.push(file);
  }
  for (const file of after.entries.keys()) {
    if (!before.entries.has(file)) changed.push(file);
  }
  return changed.sort();
}

function display(root: string, absolute: string): string {
  const relative = path.relative(root, absolute.split('/').join(path.sep));
  return relative === '' ? absolute : relative;
}

/** Throws with a readable list when the repository changed (AC-032). */
export function assertFingerprintEqual(before: Fingerprint, after: Fingerprint): void {
  const changed = diffFingerprints(before, after);
  if (changed.length === 0) return;
  const lines = changed.map((file) => `  ${display(before.root, file)}`).join('\n');
  throw new Error(`repository changed during a read-only operation (AC-032):\n${lines}`);
}

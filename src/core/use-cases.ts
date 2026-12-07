// Use cases shared by every interface (CLI, dashboard, future integrations). They orchestrate
// analyzers into validated reports and never format output or touch storage (ARCHITECTURE.md §4).
import { readFileSync } from 'node:fs';
import {
  analyzeBranches as analyzeBranchList,
  analyzeRemoteOnly,
  detectDefaultBranch,
  loadRefs,
  primaryRemote,
  type RefInventory,
} from '../analyzers/branches.js';
import { commitDetail, countCommits, diffFiles, readLog, toCommit, totalsOf } from '../analyzers/history.js';
import {
  detectOperation,
  discoverRepository,
  listRemotes,
  listWorktrees,
  remoteFreshness,
  type RepoHandle,
} from '../analyzers/repository.js';
import { analyzeWorkingTree } from '../analyzers/working-tree.js';
import { applyRepositoryConfig, loadUserConfig, resolveHome } from '../config/config.js';
import { GitRunner } from '../git/runner.js';
import { syncFrom } from '../git/parsers.js';
import { recordScan } from '../session/record.js';
import type { EffectiveConfig, UserConfig } from '../schemas/config.js';
import { RepoSenseError } from '../schemas/errors.js';
import { RefInputSchema, type BranchSort } from '../schemas/input.js';
import {
  BranchesReportSchema,
  CompareReportSchema,
  HistoryReportSchema,
  SCHEMA_VERSION,
  ScanReportSchema,
  SessionReportSchema,
  StatusReportSchema,
  type BranchesReport,
  type Commit,
  type CompareReport,
  type DefaultBranch,
  type FileChange,
  type HeadInfo,
  type HistoryReport,
  type RemoteFreshness,
  type RemoteInfo,
  type ScanError,
  type ScanReport,
  type SessionReport,
  type StatusReport,
} from '../schemas/report.js';
import { deriveFindings, shortRef } from './findings.js';

export const TOOL_VERSION: string = (() => {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

export interface RepoContext {
  repo: RepoHandle;
  config: EffectiveConfig;
  home: string;
}

export interface OpenOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  configPath?: string | undefined;
  overrides?: UserConfig;
  git?: GitRunner;
  onInvoke?: (args: readonly string[]) => void;
}

/** Resolves configuration, locates Git and discovers the repository (exit codes 2-4 on failure). */
export async function openRepository(options: OpenOptions): Promise<RepoContext> {
  const env = options.env ?? process.env;
  const home = resolveHome(env);
  const user = await loadUserConfig({ home, configPath: options.configPath, env });
  const timeoutMs = options.overrides?.git?.commandTimeoutMs ?? user.git.commandTimeoutMs;
  const git =
    options.git ??
    (await GitRunner.create({
      timeoutMs,
      concurrency: user.git.concurrency,
      env,
      ...(options.onInvoke ? { onInvoke: options.onInvoke } : {}),
    }));
  const repo = await discoverRepository(git, options.cwd);
  const config = await applyRepositoryConfig(user, repo.root, { env, ...(options.overrides ? { overrides: options.overrides } : {}) });
  return { repo, config, home };
}

function envelope(ctx: RepoContext, started: number, scanErrors: ScanError[], head: HeadInfo) {
  return {
    schemaVersion: SCHEMA_VERSION,
    tool: { name: 'reposense' as const, version: TOOL_VERSION },
    generatedAt: new Date().toISOString(),
    durationMs: Math.max(0, Math.round(performance.now() - started)),
    complete: scanErrors.length === 0,
    scanErrors,
    repository: {
      id: null,
      name: ctx.repo.name,
      root: ctx.repo.root,
      gitDir: ctx.repo.gitDir,
      commonDir: ctx.repo.commonDir,
      isLinkedWorktree: ctx.repo.isLinkedWorktree,
      gitVersion: ctx.repo.git.version,
      shallow: ctx.repo.shallow,
    },
    head,
  };
}

/** Runs an analyzer; failures become scanErrors instead of failing the whole report (§11). */
async function attempt<T>(name: string, errors: ScanError[], fallback: T, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof RepoSenseError && error.code === 'E_GIT_FORBIDDEN') throw error;
    errors.push({
      analyzer: name,
      code: error instanceof RepoSenseError ? error.code : 'E_INTERNAL',
      message: error instanceof Error ? error.message : String(error),
    });
    return fallback;
  }
}

const UNKNOWN_DEFAULT: DefaultBranch = { name: null, localRef: null, comparisonRef: null, source: 'unknown', confidence: 'none' };
const UNKNOWN_FRESHNESS: RemoteFreshness = { lastFetchAt: null, ageHours: null, state: 'unknown', basis: 'FETCH_HEAD' };

interface RepoBasics {
  head: HeadInfo;
  refs: RefInventory;
  remotes: RemoteInfo[];
  freshness: RemoteFreshness;
  defaultBranch: DefaultBranch;
  primary: string | null;
}

async function loadBasics(ctx: RepoContext, errors: ScanError[], head: HeadInfo): Promise<RepoBasics> {
  const { repo, config } = ctx;
  const [refs, remotes, freshness] = await Promise.all([
    attempt('branches', errors, { local: [], remote: [] } as RefInventory, () => loadRefs(repo)),
    attempt('remotes', errors, [] as RemoteInfo[], () => listRemotes(repo)),
    attempt('remotes', errors, UNKNOWN_FRESHNESS, () => remoteFreshness(repo.commonDir, config.remote)),
  ]);
  const current = refs.local.find((r) => r.name === head.branch);
  const primary = primaryRemote(remotes, current?.upstreamRemote || null);
  const defaultBranch = await attempt('defaultBranch', errors, UNKNOWN_DEFAULT, () =>
    detectDefaultBranch(repo, refs, primary, { configured: config.defaultBranch, baseRef: config.baseRef }),
  );
  return { head, refs, remotes, freshness, defaultBranch, primary };
}

export interface ScanOptions {
  untracked?: 'normal' | 'no';
}

/** Current OID of the default comparison ref, used to compare default-branch progress. */
async function comparisonOid(ctx: RepoContext, report: ScanReport): Promise<string | null> {
  const ref = report.defaultBranch.comparisonRef;
  if (!ref) return null;
  try {
    const res = await ctx.repo.git.run(ctx.repo.root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
    return res.exitCode === 0 ? res.stdout.toString('utf8').trim() || null : null;
  } catch {
    return null;
  }
}

/** Full repository report (FR-001 - FR-025, TECHNICAL_SPEC.md §6.1). No session data. */
export async function scanRepository(ctx: RepoContext, options: ScanOptions = {}): Promise<ScanReport> {
  const started = performance.now();
  const { repo, config } = ctx;
  const errors: ScanError[] = [];
  const [{ head, workingTree }, operation, worktrees] = await Promise.all([
    analyzeWorkingTree(repo, { untracked: options.untracked ?? config.workingTree.untracked, maxFiles: config.workingTree.maxFiles }),
    attempt('operation', errors, { state: 'none' as const, detail: null }, () => detectOperation(repo.gitDir)),
    attempt('worktrees', errors, [], () => listWorktrees(repo)),
  ]);
  const basics = await loadBasics(ctx, errors, head);
  const { branches, analyzed, skipped } = await attempt('branches', errors, { branches: [], analyzed: 0, skipped: 0 }, () =>
    analyzeBranchList(repo, basics.refs, basics.defaultBranch, head.branch, config.branches),
  );
  const recentCommits: Commit[] =
    head.unborn || config.scan.recentCommits === 0
      ? []
      : await attempt('history', errors, [], async () =>
          (await readLog(repo, { revisions: ['HEAD'], maxCount: config.scan.recentCommits, numstat: true })).map((c) =>
            toCommit(c, { withStats: true }),
          ),
        );
  const base = basics.defaultBranch.comparisonRef;
  const changesAgainstDefault =
    base && !head.unborn
      ? await attempt('changes', errors, null, async () => {
          const mb = await repo.git.run(repo.root, ['merge-base', 'HEAD', base]);
          const mergeBase = mb.exitCode === 0 ? mb.stdout.toString('utf8').trim() : null;
          const files = mergeBase ? await diffFiles(repo, base, 'HEAD', true) : [];
          const cap = config.workingTree.maxFiles;
          return { baseRef: base, mergeBase, files: files.slice(0, cap), totals: totalsOf(files), truncated: files.length > cap };
        })
      : null;
  const findings = deriveFindings({
    repositoryName: repo.name,
    head,
    operation,
    workingTree,
    defaultBranch: basics.defaultBranch,
    branches,
    branchesSkipped: skipped,
    remotes: basics.remotes,
    remoteFreshness: basics.freshness,
    shallow: repo.shallow,
    scanErrors: errors,
  });
  return ScanReportSchema.parse({
    ...envelope(ctx, started, errors, head),
    command: 'scan',
    defaultBranch: basics.defaultBranch,
    operation,
    workingTree,
    worktrees,
    remotes: basics.remotes,
    remoteFreshness: basics.freshness,
    branchesAnalyzed: analyzed,
    branchesSkipped: skipped,
    branches,
    recentCommits,
    changesAgainstDefault,
    findings,
  });
}

/** HEAD, operation and working tree only (TECHNICAL_SPEC.md §6.2). */
export async function getStatus(ctx: RepoContext, options: ScanOptions = {}): Promise<StatusReport> {
  const started = performance.now();
  const { repo, config } = ctx;
  const errors: ScanError[] = [];
  const [{ head, workingTree }, operation, freshness] = await Promise.all([
    analyzeWorkingTree(repo, { untracked: options.untracked ?? config.workingTree.untracked, maxFiles: config.workingTree.maxFiles }),
    attempt('operation', errors, { state: 'none' as const, detail: null }, () => detectOperation(repo.gitDir)),
    attempt('remotes', errors, UNKNOWN_FRESHNESS, () => remoteFreshness(repo.commonDir, config.remote)),
  ]);
  const findings = deriveFindings({ repositoryName: repo.name, head, operation, workingTree, remoteFreshness: freshness, scanErrors: errors });
  return StatusReportSchema.parse({
    ...envelope(ctx, started, errors, head),
    command: 'status',
    operation,
    workingTree,
    remoteFreshness: freshness,
    findings,
  });
}

async function headOnly(repo: RepoHandle): Promise<HeadInfo> {
  return (await analyzeWorkingTree(repo, { untracked: 'no', maxFiles: 1 })).head;
}

/** Branch synchronization table (TECHNICAL_SPEC.md §6.3). */
export async function getBranches(ctx: RepoContext, options: { remote?: boolean; sort?: BranchSort } = {}): Promise<BranchesReport> {
  const started = performance.now();
  const { repo, config } = ctx;
  const errors: ScanError[] = [];
  const head = await headOnly(repo);
  const [basics, worktrees] = await Promise.all([loadBasics(ctx, errors, head), attempt('worktrees', errors, [], () => listWorktrees(repo))]);
  const result = await attempt('branches', errors, { branches: [], analyzed: 0, skipped: 0 }, () =>
    analyzeBranchList(repo, basics.refs, basics.defaultBranch, head.branch, config.branches),
  );
  const sort = options.sort ?? 'recent';
  const branches = [...result.branches].sort((a, b) => {
    if (sort === 'name') return a.name < b.name ? -1 : 1;
    if (sort === 'behind') return (b.base?.sync?.behind ?? -1) - (a.base?.sync?.behind ?? -1) || (a.name < b.name ? -1 : 1);
    return b.tipCommittedAt.localeCompare(a.tipCommittedAt) || (a.name < b.name ? -1 : 1);
  });
  const remoteOnlyBranches = options.remote
    ? await attempt('branches', errors, [], () => analyzeRemoteOnly(repo, basics.refs, basics.defaultBranch.comparisonRef, config.branches.maxBranches))
    : undefined;
  const findings = deriveFindings({
    repositoryName: repo.name,
    head,
    defaultBranch: basics.defaultBranch,
    branches,
    branchesSkipped: result.skipped,
    remotes: basics.remotes,
    remoteFreshness: basics.freshness,
    shallow: repo.shallow,
    scanErrors: errors,
  });
  return BranchesReportSchema.parse({
    ...envelope(ctx, started, errors, head),
    command: 'branches',
    defaultBranch: basics.defaultBranch,
    worktrees,
    remotes: basics.remotes,
    remoteFreshness: basics.freshness,
    branchesAnalyzed: result.analyzed,
    branchesSkipped: result.skipped,
    branches,
    ...(remoteOnlyBranches ? { remoteOnlyBranches } : {}),
    findings,
  });
}

/** Resolves user ref input (TECHNICAL_SPEC.md §6.4): validated, then resolved with --end-of-options. */
export async function resolveRef(repo: RepoHandle, input: string, primary: string | null): Promise<{ input: string; ref: string | null; oid: string }> {
  const parsed = RefInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new RepoSenseError('E_INVALID_INPUT', `invalid ref '${input}': ${parsed.error.issues[0]?.message ?? 'invalid'}`, {
      hint: 'pass a branch name, tag, commit ID or HEAD~N',
    });
  }
  const verify = async (candidate: string) => {
    const res = await repo.git.run(repo.root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${candidate}^{commit}`]);
    return res.exitCode === 0 ? res.stdout.toString('utf8').trim() : null;
  };
  const plain = /^[^~^]+$/.test(input) && !input.startsWith('refs/') && input !== 'HEAD';
  const candidates = plain ? [`refs/heads/${input}`, ...(primary ? [`refs/remotes/${primary}/${input}`] : [])] : [];
  for (const candidate of candidates) {
    const oid = await verify(candidate);
    if (oid) return { input, ref: candidate, oid };
  }
  const oid = await verify(input);
  if (!oid) throw new RepoSenseError('E_REF_NOT_FOUND', `unknown ref: '${input}'`, { hint: 'check the name with `reposense branches`' });
  const sym = await repo.git.run(repo.root, ['rev-parse', '--symbolic-full-name', '--end-of-options', input]);
  const ref = sym.exitCode === 0 ? sym.stdout.toString('utf8').trim() || null : null;
  return { input, ref, oid };
}

/** Compares head (default HEAD) against base (FR-015, TECHNICAL_SPEC.md §6.4). */
export async function compareRefs(
  ctx: RepoContext,
  baseInput: string,
  headInput = 'HEAD',
  options: { maxCommits?: number; files?: boolean } = {},
): Promise<CompareReport> {
  const started = performance.now();
  const { repo } = ctx;
  const errors: ScanError[] = [];
  const head = await headOnly(repo);
  const basics = await loadBasics(ctx, errors, head);
  const base = await resolveRef(repo, baseInput, basics.primary);
  const target = await resolveRef(repo, headInput, basics.primary);
  const counts = (await repo.git.text(repo.root, ['rev-list', '--left-right', '--count', '--end-of-options', `${target.oid}...${base.oid}`])).trim();
  const [ahead = 0, behind = 0] = counts.split(/\s+/).map(Number);
  const mb = await repo.git.run(repo.root, ['merge-base', base.oid, target.oid]);
  const mergeBase = mb.exitCode === 0 ? mb.stdout.toString('utf8').trim() : null;
  const max = options.maxCommits ?? 50;
  const side = async (from: string, to: string, total: number) => ({
    items: max === 0 ? [] : (await readLog(repo, { revisions: [`${from}..${to}`], maxCount: max })).map((c) => toCommit(c)),
    total,
    truncated: total > max,
  });
  const [headOnlyCommits, baseOnlyCommits] = await Promise.all([side(base.oid, target.oid, ahead), side(target.oid, base.oid, behind)]);
  const files: FileChange[] = mergeBase ? await diffFiles(repo, base.oid, target.oid, true) : [];
  const findings = deriveFindings({ repositoryName: repo.name, head, scanErrors: errors });
  return CompareReportSchema.parse({
    ...envelope(ctx, started, errors, head),
    command: 'compare',
    defaultBranch: basics.defaultBranch,
    remotes: basics.remotes,
    remoteFreshness: basics.freshness,
    comparison: {
      base,
      head: target,
      sync: syncFrom(ahead, behind, mergeBase !== null),
      mergeBase,
      headOnlyCommits,
      baseOnlyCommits,
      files: options.files === false ? [] : files,
      totals: totalsOf(files),
      remoteFreshness: base.ref?.startsWith('refs/remotes/') ? basics.freshness : null,
    },
    findings,
  });
}

export interface HistoryOptions {
  since?: Date | null;
  until?: Date | null;
  ref?: string;
  all?: boolean;
  maxCount?: number;
  stat?: boolean;
  /** Per-commit file/line totals without the file list (dashboard). */
  stats?: boolean;
}

/** Recent commits (FR-020 - FR-022, TECHNICAL_SPEC.md §6.5). */
export async function getHistory(ctx: RepoContext, options: HistoryOptions = {}): Promise<HistoryReport> {
  const started = performance.now();
  const { repo, config } = ctx;
  const errors: ScanError[] = [];
  const head = await headOnly(repo);
  let revisions: string[];
  let refLabel: string | null;
  if (options.all) {
    revisions = (await loadRefs(repo)).local.map((r) => r.ref);
    refLabel = null;
  } else if (options.ref && options.ref !== 'HEAD') {
    const remotes = await listRemotes(repo);
    const resolved = await resolveRef(repo, options.ref, primaryRemote(remotes, null));
    revisions = [resolved.ref ?? resolved.oid];
    refLabel = options.ref;
  } else {
    revisions = head.unborn ? [] : ['HEAD'];
    refLabel = 'HEAD';
  }
  const maxCount = options.maxCount ?? config.history.maxCount;
  const window = { since: options.since ?? null, until: options.until ?? null };
  const [raw, total] =
    revisions.length === 0
      ? [[], 0]
      : await Promise.all([
          readLog(repo, { revisions, maxCount, ...window, numstat: Boolean(options.stat || options.stats), source: Boolean(options.all) }),
          countCommits(repo, revisions, window),
        ]);
  const commits = raw.map((c) => {
    const commit = toCommit(c, { withFiles: Boolean(options.stat), withStats: Boolean(options.stat || options.stats) });
    if (options.all && c.source) commit.branches = [shortRef(c.source)];
    return commit;
  });
  return HistoryReportSchema.parse({
    ...envelope(ctx, started, errors, head),
    command: 'history',
    history: {
      ref: refLabel,
      all: Boolean(options.all),
      since: window.since?.toISOString() ?? null,
      until: window.until?.toISOString() ?? null,
      commits,
      total,
      truncated: total > commits.length,
    },
  });
}

export interface SinceLastSessionOptions extends ScanOptions {
  /** Explicit baseline overrides (CLI --session / --scan). */
  sessionId?: string;
  scanId?: string;
  /** Persist the current state after comparing it (CLI --record). */
  record?: boolean;
}

/**
 * Changes since the previous recorded scan (FR-032 - FR-034, docs/SESSION_TRACKING.md §6).
 * The current state is compared read-only unless `record` is true.
 */
export async function getSinceLastSession(
  ctx: RepoContext,
  options: SinceLastSessionOptions = {},
): Promise<SessionReport> {
  const report = await scanRepository(ctx, {
    ...(options.untracked ? { untracked: options.untracked } : {}),
  });
  const recorded = await recordScan({
    report,
    config: ctx.config,
    home: ctx.home,
    trigger: 'cli-since-last-session',
    sessionSource: 'cli',
    persist: options.record ?? false,
    ...(options.scanId ? { baselineScanId: options.scanId } : {}),
    ...(options.sessionId ? { baselineSessionId: options.sessionId } : {}),
    defaultComparisonOid: await comparisonOid(ctx, report),
  });
  if (recorded.session.status === 'unavailable') {
    throw new RepoSenseError(
      'E_STORAGE_UNAVAILABLE',
      recorded.session.notes?.[0] ?? 'session storage unavailable',
      { hint: 'check permissions for REPOSENSE_HOME or delete the database file to reset local history' },
    );
  }
  return SessionReportSchema.parse({
    ...report,
    command: 'since-last-session',
    ...(recorded.scanId ? { scanId: recorded.scanId } : {}),
    session: recorded.session,
  });
}

/** One commit's metadata and changed files (dashboard commit detail). */
export async function getCommit(ctx: RepoContext, oid: string) {
  return commitDetail(ctx.repo, oid);
}

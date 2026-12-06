// Report model (DATA_MODEL.md §4, §6). These schemas are the single source of truth for report
// types: TypeScript types are inferred with z.infer, never written by hand (AGENTS.md §3).
import { z } from 'zod';

export const SCHEMA_VERSION = '1.0';

const Count = z.number().int().nonnegative();
const IsoDate = z.string();

export const SyncStatusSchema = z.enum(['synchronized', 'ahead', 'behind', 'diverged', 'unrelated']);
export const SyncInfoSchema = z.object({ ahead: Count, behind: Count, status: SyncStatusSchema });

export const UpstreamInfoSchema = z.object({
  state: z.enum(['tracking', 'none', 'gone']),
  name: z.string().nullable(),
  ref: z.string().nullable(),
  sync: SyncInfoSchema.nullable(),
});

export const RepositoryInfoSchema = z.object({
  id: z.string().nullable(),
  name: z.string(),
  root: z.string(),
  gitDir: z.string(),
  commonDir: z.string(),
  isLinkedWorktree: z.boolean(),
  gitVersion: z.string(),
  shallow: z.boolean(),
});

export const HeadInfoSchema = z.object({
  branch: z.string().nullable(),
  oid: z.string().nullable(),
  detached: z.boolean(),
  unborn: z.boolean(),
  upstream: UpstreamInfoSchema.nullable(),
});

export const DefaultBranchSchema = z.object({
  name: z.string().nullable(),
  localRef: z.string().nullable(),
  comparisonRef: z.string().nullable(),
  source: z.enum(['config', 'remote-head', 'conventional-name', 'init-default-branch', 'unknown']),
  confidence: z.enum(['high', 'medium', 'low', 'none']),
});

export const OperationSchema = z.object({
  state: z.enum(['none', 'merge', 'rebase', 'cherry-pick', 'revert', 'bisect']),
  detail: z.string().nullable(),
});

export const FileStatusSchema = z.enum([
  'added',
  'modified',
  'deleted',
  'renamed',
  'copied',
  'type-changed',
  'unmerged',
]);

export const FileChangeSchema = z.object({
  path: z.string(),
  previousPath: z.string().optional(),
  status: FileStatusSchema,
  insertions: Count.nullable(),
  deletions: Count.nullable(),
});

const LineStats = z.object({ insertions: Count, deletions: Count });

export const WorkingTreeSchema = z.object({
  clean: z.boolean(),
  counts: z.object({
    staged: Count,
    unstaged: Count,
    untracked: Count,
    conflicted: Count,
    deleted: Count,
    renamed: Count,
  }),
  staged: z.array(FileChangeSchema),
  unstaged: z.array(FileChangeSchema),
  untracked: z.array(z.string()),
  conflicted: z.array(z.string()),
  untrackedScanned: z.boolean(),
  lineStats: z.object({ staged: LineStats, unstaged: LineStats }),
  truncated: z.boolean(),
});

export const RemoteInfoSchema = z.object({ name: z.string(), url: z.string().nullable() });

export const RemoteFreshnessSchema = z.object({
  lastFetchAt: IsoDate.nullable(),
  ageHours: z.number().nullable(),
  state: z.enum(['fresh', 'aging', 'stale', 'unknown']),
  basis: z.literal('FETCH_HEAD'),
});

export const WorktreeInfoSchema = z.object({
  path: z.string(),
  branch: z.string().nullable(),
  oid: z.string().nullable(),
  isCurrent: z.boolean(),
  isMain: z.boolean(),
  locked: z.boolean(),
  prunable: z.boolean(),
});

export const BranchInfoSchema = z.object({
  name: z.string(),
  ref: z.string(),
  oid: z.string(),
  isCurrent: z.boolean(),
  checkedOutIn: z.string().nullable(),
  tipCommittedAt: IsoDate,
  ageDays: Count,
  upstream: UpstreamInfoSchema,
  // sync is null when the comparison could not be computed (e.g. Git timed out).
  base: z.object({ ref: z.string(), sync: SyncInfoSchema.nullable() }).nullable(),
  stale: z.boolean(),
  mergedIntoDefault: z.boolean().nullable(),
});

export const CommitSchema = z.object({
  oid: z.string(),
  shortOid: z.string(),
  subject: z.string(),
  authorName: z.string(),
  authoredAt: IsoDate,
  committedAt: IsoDate,
  isMerge: z.boolean(),
  branches: z.array(z.string()).optional(),
  files: z.array(FileChangeSchema).optional(),
  stats: z.object({ files: Count, insertions: Count, deletions: Count }).optional(),
});

const DiffTotals = z.object({ files: Count, insertions: Count, deletions: Count });

export const ChangesAgainstDefaultSchema = z.object({
  baseRef: z.string(),
  mergeBase: z.string().nullable(),
  files: z.array(FileChangeSchema),
  totals: DiffTotals,
  truncated: z.boolean(),
});

export const FindingCodeSchema = z.enum([
  'OPERATION_IN_PROGRESS',
  'MERGE_CONFLICTS',
  'DETACHED_HEAD',
  'UNBORN_BRANCH',
  'WORKING_TREE_DIRTY',
  'UNTRACKED_FILES',
  'CURRENT_BEHIND_UPSTREAM',
  'CURRENT_DIVERGED_UPSTREAM',
  'CURRENT_AHEAD_UPSTREAM',
  'BRANCH_BEHIND_DEFAULT',
  'BRANCH_UNRELATED',
  'NO_UPSTREAM',
  'UPSTREAM_GONE',
  'STALE_BRANCH',
  'BRANCH_CHECKED_OUT_ELSEWHERE',
  'LOCAL_DEFAULT_BEHIND_REMOTE',
  'DEFAULT_BRANCH_UNKNOWN',
  'NO_REMOTES',
  'REMOTE_REFS_AGING',
  'REMOTE_REFS_STALE',
  'REMOTE_FRESHNESS_UNKNOWN',
  'SHALLOW_REPOSITORY',
  'FILE_OVERLAP',
  'BRANCHES_TRUNCATED',
  'HISTORY_REWRITTEN',
  'SCAN_INCOMPLETE',
  'SESSION_STORAGE_UNAVAILABLE',
]);

export const SeveritySchema = z.enum(['info', 'warning', 'critical']);

export const FindingSchema = z.object({
  code: FindingCodeSchema,
  severity: SeveritySchema,
  subject: z.object({
    type: z.enum(['repository', 'branch', 'worktree', 'file']),
    name: z.string(),
  }),
  message: z.string(),
  data: z.record(z.string(), z.unknown()).optional(),
  suggestion: z
    .object({
      kind: z.enum(['inspect', 'user-action']),
      command: z.string(),
      description: z.string().optional(),
    })
    .optional(),
});

export const ScanErrorSchema = z.object({
  analyzer: z.string(),
  code: z.string(),
  message: z.string(),
});

const RefChange = z.object({ ref: z.string(), oid: z.string() });

export const SessionSectionSchema = z.object({
  status: z.enum(['compared', 'no-baseline', 'unavailable']),
  current: z
    .object({
      sessionId: z.string(),
      source: z.enum(['cli', 'claude', 'env', 'dashboard']),
    })
    .optional(),
  baseline: z
    .object({
      scanId: z.string(),
      sessionId: z.string().optional(),
      recordedAt: IsoDate,
      toolVersion: z.string().optional(),
    })
    .optional(),
  summary: z
    .object({
      refsAdvanced: Count,
      refsAdded: Count,
      refsDeleted: Count,
      refsRewritten: Count,
      newlyMerged: z.array(z.string()),
    })
    .optional(),
  head: z
    .object({
      before: z.object({ branch: z.string().nullable(), oid: z.string().nullable() }),
      after: z.object({ branch: z.string().nullable(), oid: z.string().nullable() }),
      changed: z.boolean(),
    })
    .optional(),
  refs: z
    .object({
      added: z.array(RefChange),
      deleted: z.array(RefChange.extend({ merged: z.boolean() })),
      advanced: z.array(
        z.object({ ref: z.string(), from: z.string(), to: z.string(), newCommits: Count }),
      ),
      rewritten: z.array(
        z.object({
          ref: z.string(),
          from: z.string(),
          to: z.string(),
          newCommits: Count.nullable(),
        }),
      ),
    })
    .optional(),
  newlyMerged: z.array(z.string()).optional(),
  defaultBranchAdvancedBy: Count.nullable().optional(),
  workingTree: z
    .object({
      before: z.object({
        staged: Count,
        unstaged: Count,
        untracked: Count.nullable(),
        conflicted: Count,
      }),
      after: z.object({
        staged: Count,
        unstaged: Count,
        untracked: Count.nullable(),
        conflicted: Count,
      }),
      newlyDirty: z.array(z.string()),
      newlyClean: z.array(z.string()),
      pathsAvailable: z.boolean(),
    })
    .optional(),
  fetchedSinceBaseline: z.boolean().nullable().optional(),
  notes: z.array(z.string()).optional(),
});

export const ComparisonSchema = z.object({
  base: z.object({ input: z.string(), ref: z.string().nullable(), oid: z.string() }),
  head: z.object({ input: z.string(), ref: z.string().nullable(), oid: z.string() }),
  sync: SyncInfoSchema,
  mergeBase: z.string().nullable(),
  headOnlyCommits: z.object({ items: z.array(CommitSchema), total: Count, truncated: z.boolean() }),
  baseOnlyCommits: z.object({ items: z.array(CommitSchema), total: Count, truncated: z.boolean() }),
  files: z.array(FileChangeSchema),
  totals: DiffTotals,
  remoteFreshness: RemoteFreshnessSchema.nullable(),
});

export const HistorySchema = z.object({
  ref: z.string().nullable(),
  all: z.boolean(),
  since: IsoDate.nullable(),
  until: IsoDate.nullable(),
  commits: z.array(CommitSchema),
  total: Count,
  truncated: z.boolean(),
});

const ReportBase = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  tool: z.object({ name: z.literal('reposense'), version: z.string() }),
  generatedAt: IsoDate,
  durationMs: Count,
  complete: z.boolean(),
  scanErrors: z.array(ScanErrorSchema),
  repository: RepositoryInfoSchema,
  head: HeadInfoSchema,
});

export const ScanReportSchema = ReportBase.extend({
  command: z.literal('scan'),
  scanId: z.string().optional(),
  defaultBranch: DefaultBranchSchema,
  operation: OperationSchema,
  workingTree: WorkingTreeSchema,
  worktrees: z.array(WorktreeInfoSchema),
  remotes: z.array(RemoteInfoSchema),
  remoteFreshness: RemoteFreshnessSchema,
  branchesAnalyzed: Count,
  branchesSkipped: Count,
  branches: z.array(BranchInfoSchema),
  recentCommits: z.array(CommitSchema),
  changesAgainstDefault: ChangesAgainstDefaultSchema.nullable(),
  session: SessionSectionSchema.optional(),
  findings: z.array(FindingSchema),
});

export const StatusReportSchema = ReportBase.extend({
  command: z.literal('status'),
  operation: OperationSchema,
  workingTree: WorkingTreeSchema,
  remoteFreshness: RemoteFreshnessSchema,
  findings: z.array(FindingSchema),
});

export const BranchesReportSchema = ReportBase.extend({
  command: z.literal('branches'),
  defaultBranch: DefaultBranchSchema,
  worktrees: z.array(WorktreeInfoSchema),
  remotes: z.array(RemoteInfoSchema),
  remoteFreshness: RemoteFreshnessSchema,
  branchesAnalyzed: Count,
  branchesSkipped: Count,
  branches: z.array(BranchInfoSchema),
  remoteOnlyBranches: z
    .array(z.object({ name: z.string(), ref: z.string(), oid: z.string(), sync: SyncInfoSchema.nullable() }))
    .optional(),
  findings: z.array(FindingSchema),
});

export const CompareReportSchema = ReportBase.extend({
  command: z.literal('compare'),
  defaultBranch: DefaultBranchSchema,
  remotes: z.array(RemoteInfoSchema),
  remoteFreshness: RemoteFreshnessSchema,
  comparison: ComparisonSchema,
  findings: z.array(FindingSchema),
});

export const HistoryReportSchema = ReportBase.extend({
  command: z.literal('history'),
  history: HistorySchema,
});

export const SessionReportSchema = ReportBase.extend({
  command: z.literal('since-last-session'),
  scanId: z.string().optional(),
  defaultBranch: DefaultBranchSchema,
  session: SessionSectionSchema,
  findings: z.array(FindingSchema),
});

export const ReportSchema = z.discriminatedUnion('command', [
  ScanReportSchema,
  StatusReportSchema,
  BranchesReportSchema,
  CompareReportSchema,
  HistoryReportSchema,
  SessionReportSchema,
]);

export type SyncStatus = z.infer<typeof SyncStatusSchema>;
export type SyncInfo = z.infer<typeof SyncInfoSchema>;
export type UpstreamInfo = z.infer<typeof UpstreamInfoSchema>;
export type RepositoryInfo = z.infer<typeof RepositoryInfoSchema>;
export type HeadInfo = z.infer<typeof HeadInfoSchema>;
export type DefaultBranch = z.infer<typeof DefaultBranchSchema>;
export type Operation = z.infer<typeof OperationSchema>;
export type FileStatus = z.infer<typeof FileStatusSchema>;
export type FileChange = z.infer<typeof FileChangeSchema>;
export type WorkingTree = z.infer<typeof WorkingTreeSchema>;
export type RemoteInfo = z.infer<typeof RemoteInfoSchema>;
export type RemoteFreshness = z.infer<typeof RemoteFreshnessSchema>;
export type WorktreeInfo = z.infer<typeof WorktreeInfoSchema>;
export type BranchInfo = z.infer<typeof BranchInfoSchema>;
export type Commit = z.infer<typeof CommitSchema>;
export type ChangesAgainstDefault = z.infer<typeof ChangesAgainstDefaultSchema>;
export type FindingCode = z.infer<typeof FindingCodeSchema>;
export type Severity = z.infer<typeof SeveritySchema>;
export type Finding = z.infer<typeof FindingSchema>;
export type ScanError = z.infer<typeof ScanErrorSchema>;
export type SessionSection = z.infer<typeof SessionSectionSchema>;
export type Comparison = z.infer<typeof ComparisonSchema>;
export type History = z.infer<typeof HistorySchema>;
export type ScanReport = z.infer<typeof ScanReportSchema>;
export type StatusReport = z.infer<typeof StatusReportSchema>;
export type BranchesReport = z.infer<typeof BranchesReportSchema>;
export type CompareReport = z.infer<typeof CompareReportSchema>;
export type HistoryReport = z.infer<typeof HistoryReportSchema>;
export type SessionReport = z.infer<typeof SessionReportSchema>;
export type Report = z.infer<typeof ReportSchema>;

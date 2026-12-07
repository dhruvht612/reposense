import type {
  BranchesReport,
  Commit,
  FileChange,
  Finding,
  HistoryReport,
  ScanReport,
  StatusReport,
  WorkingTree,
  HeadInfo,
  Operation,
  DefaultBranch,
} from '../../src/schemas/report';

export type {
  BranchesReport,
  Commit,
  FileChange,
  Finding,
  HistoryReport,
  ScanReport,
  StatusReport,
  WorkingTree,
  HeadInfo,
  Operation,
  DefaultBranch,
};

export interface ApiError {
  code: string;
  message: string;
  hint?: string;
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly hint: string | undefined;

  constructor(status: number, error: ApiError) {
    super(error.message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = error.code;
    this.hint = error.hint;
  }
}

export function getToken(): string | null {
  const hash = window.location.hash.replace(/^#/, '');
  const params = new URLSearchParams(hash);
  const token = params.get('token');
  return token && token.trim() ? token : null;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getToken();
  const headers = new Headers(init?.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

  const res = await fetch(path, { ...init, headers });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text) as unknown;
    } catch {
      throw new ApiRequestError(res.status, { code: 'E_BAD_RESPONSE', message: 'Server returned invalid JSON.' });
    }
  }

  if (!res.ok) {
    const err = (data as { error?: ApiError } | null)?.error;
    throw new ApiRequestError(res.status, err ?? { code: 'E_HTTP', message: `Request failed (${res.status}).` });
  }
  return data as T;
}

function qs(params: Record<string, string | number | boolean | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export interface RepoSummary {
  id: string;
  name: string;
  root: string;
}

export interface RepositoryDetails extends RepoSummary {
  gitDir: string;
  commonDir: string;
  isLinkedWorktree: boolean;
  shallow: boolean;
  head: HeadInfo | null;
  defaultBranch: DefaultBranch | null;
  lastScanAt: string | null;
  lastScanId: string | null;
}

export interface ChangesResponse {
  head: HeadInfo;
  workingTree: WorkingTree;
  baseComparison: {
    baseRef: string;
    mergeBase: string | null;
    files: FileChange[];
    totals: { files: number; insertions: number; deletions: number };
    truncated: boolean;
  } | null;
  operation: Operation;
}

export interface FindingsResponse {
  findings: Finding[];
  generatedAt: string;
  scanId: string | null;
}

export interface CommitDetail {
  commit: Commit & { files?: FileChange[]; stats?: { files: number; insertions: number; deletions: number } };
  parents: string[];
  files: FileChange[];
}

export interface ScanRow {
  id: string;
  sessionId: string | null;
  trigger: string | null;
  startedAt: string;
  durationMs: number | null;
  complete: boolean;
  headBranch: string | null;
  headOid: string | null;
  defaultBranch: string | null;
  operation: string | null;
  stagedCount: number | null;
  unstagedCount: number | null;
  untrackedCount: number | null;
  conflictedCount: number | null;
  branchesSkipped: number | null;
}

export interface SessionRow {
  id: string;
  startedAt: string;
  endedAt: string | null;
  source: string | null;
  host: string | null;
  user: string | null;
  label: string | null;
}

export interface SessionDiff {
  status: 'compared' | 'no-baseline' | 'unavailable';
  summary?: {
    refsAdvanced: number;
    refsAdded: number;
    refsDeleted: number;
    refsRewritten: number;
    newlyMerged: string[];
  };
  head?: {
    before: { branch: string | null; oid: string | null };
    after: { branch: string | null; oid: string | null };
    changed: boolean;
  };
  notes?: string[];
}

export interface SessionsResponse {
  sessions: SessionRow[];
  scans: ScanRow[];
  diffs?: Array<{ scanId: string; baselineScanId: string | null; session: SessionDiff }>;
  error?: string;
}

export interface ConfigResponse {
  config: Record<string, unknown>;
  defaultBranch: DefaultBranch | null;
}

export const api = {
  repositories: () => request<RepoSummary[]>('/api/repositories'),
  repository: (repo: string) => request<RepositoryDetails>(`/api/repository${qs({ repo })}`),
  scan: (repo: string) => request<ScanReport>(`/api/scan${qs({ repo })}`),
  runScan: (repo: string, body: { staleDays?: number; maxBranches?: number; recentCommits?: number } = {}) =>
    request<ScanReport>(`/api/scan${qs({ repo })}`, { method: 'POST', body: JSON.stringify(body) }),
  status: (repo: string) => request<StatusReport>(`/api/status${qs({ repo })}`),
  branches: (repo: string) => request<BranchesReport>(`/api/branches${qs({ repo })}`),
  commits: (repo: string, params: { ref?: string; all?: boolean; since?: string; limit?: number } = {}) =>
    request<HistoryReport>(`/api/commits${qs({ repo, ref: params.ref, all: params.all, since: params.since, limit: params.limit })}`),
  commit: (repo: string, oid: string) => request<CommitDetail>(`/api/commits/${encodeURIComponent(oid)}${qs({ repo })}`),
  changes: (repo: string) => request<ChangesResponse>(`/api/changes${qs({ repo })}`),
  findings: (repo: string) => request<FindingsResponse>(`/api/findings${qs({ repo })}`),
  sessions: (repo: string) => request<SessionsResponse>(`/api/sessions${qs({ repo })}`),
  config: (repo: string) => request<ConfigResponse>(`/api/config${qs({ repo })}`),
  compare: (repo: string, base: string, head?: string) =>
    request<unknown>(`/api/compare${qs({ repo, base, head })}`),
};

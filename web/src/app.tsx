import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  GitBranch,
  History,
  LayoutDashboard,
  RefreshCw,
  ScrollText,
  FileDiff,
} from 'lucide-react';
import { api, ApiRequestError, getToken, type RepoSummary, type RepositoryDetails } from './api';
import { Badge, ErrorState, Loading } from './components/ui';
import { OverviewPage } from './pages/Overview';
import { BranchesPage } from './pages/Branches';
import { HistoryPage } from './pages/History';
import { ChangesPage } from './pages/Changes';
import { SessionsPage } from './pages/Sessions';

type Page = 'overview' | 'branches' | 'history' | 'changes' | 'sessions';

const NAV: Array<{ id: Page; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'branches', label: 'Branches', icon: GitBranch },
  { id: 'history', label: 'History', icon: History },
  { id: 'changes', label: 'Changes', icon: FileDiff },
  { id: 'sessions', label: 'Sessions', icon: ScrollText },
];

export function App() {
  const token = getToken();
  const [repos, setRepos] = useState<RepoSummary[]>([]);
  const [repoId, setRepoId] = useState<string>('');
  const [repoDetails, setRepoDetails] = useState<RepositoryDetails | null>(null);
  const [page, setPage] = useState<Page>('overview');
  const [loadingRepos, setLoadingRepos] = useState(true);
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const selectedRepo = useMemo(() => repos.find((r) => r.id === repoId) ?? null, [repos, repoId]);

  const loadRepos = useCallback(async () => {
    setLoadingRepos(true);
    setError(null);
    try {
      const list = await api.repositories();
      setRepos(list);
      setRepoId((prev) => (prev && list.some((r) => r.id === prev) ? prev : list[0]?.id ?? ''));
    } catch (e) {
      if (e instanceof ApiRequestError) setError({ message: e.message, hint: e.hint });
      else setError({ message: e instanceof Error ? e.message : String(e) });
    } finally {
      setLoadingRepos(false);
    }
  }, []);

  useEffect(() => {
    void loadRepos();
  }, [loadRepos]);

  useEffect(() => {
    if (!repoId) { setRepoDetails(null); return; }
    let cancelled = false;
    void (async () => {
      try {
        const details = await api.repository(repoId);
        if (!cancelled) setRepoDetails(details);
      } catch {
        if (!cancelled) setRepoDetails(null);
      }
    })();
    return () => { cancelled = true; };
  }, [repoId, refreshKey]);

  if (!token) {
    return (
      <Shell>
        <div className="mx-auto max-w-2xl py-16">
          <ErrorState
            title="Dashboard token missing"
            message="This dashboard requires the one-time token from the URL hash."
            hint="Open the full URL printed by `reposense dashboard` (it includes #token=...)."
          />
        </div>
      </Shell>
    );
  }

  return (
    <div className="min-h-screen text-[var(--ink)]">
      <div className="border-b border-[var(--line)] bg-white/80 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--brand)] text-white shadow-sm">
              <Activity className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-semibold tracking-tight">RepoSense</h1>
                <Badge label="Local dashboard" tone="info" />
              </div>
              <p className="text-sm text-[var(--muted)]">Read-only Git intelligence for the repository you trust.</p>
            </div>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <label className="flex items-center gap-2 text-sm text-[var(--muted)]">
              <span className="font-medium">Repository</span>
              <select
                className="min-w-[220px] rounded-lg border border-[var(--line)] bg-white px-3 py-2 text-sm text-[var(--ink)] shadow-sm outline-none focus:border-[var(--brand)]"
                value={repoId}
                onChange={(e) => setRepoId(e.target.value)}
                disabled={repos.length === 0}
              >
                {repos.length === 0 ? <option value="">No repositories</option> : null}
                {repos.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => { void loadRepos(); setRefreshKey((k) => k + 1); }}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-[var(--line)] bg-white px-3 py-2 text-sm font-medium text-[var(--ink)] shadow-sm hover:bg-slate-50"
            >
              <RefreshCw className="h-4 w-4" />
              Refresh
            </button>
          </div>
        </div>

        <div className="mx-auto max-w-7xl px-4">
          <nav className="flex gap-1 overflow-x-auto pb-2">
            {NAV.map((item) => {
              const Icon = item.icon;
              const active = page === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setPage(item.id)}
                  className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                    active
                      ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                      : 'text-[var(--muted)] hover:bg-slate-100 hover:text-[var(--ink)]'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </button>
              );
            })}
          </nav>
        </div>
      </div>

      <main className="mx-auto max-w-7xl px-4 py-6">
        {loadingRepos ? <Loading label="Loading repositories…" /> : null}
        {!loadingRepos && error ? <ErrorState message={error.message} hint={error.hint} /> : null}
        {!loadingRepos && !error && !selectedRepo ? (
          <ErrorState title="No repository available" message="Start the dashboard with a path to a Git repository." />
        ) : null}

        {!loadingRepos && !error && selectedRepo ? (
          <div className="space-y-5">
            <RepoHeader repo={selectedRepo} details={repoDetails} />
            {page === 'overview' ? <OverviewPage repoId={selectedRepo.id} refreshKey={refreshKey} /> : null}
            {page === 'branches' ? <BranchesPage repoId={selectedRepo.id} refreshKey={refreshKey} /> : null}
            {page === 'history' ? <HistoryPage repoId={selectedRepo.id} refreshKey={refreshKey} /> : null}
            {page === 'changes' ? <ChangesPage repoId={selectedRepo.id} refreshKey={refreshKey} /> : null}
            {page === 'sessions' ? <SessionsPage repoId={selectedRepo.id} refreshKey={refreshKey} /> : null}
          </div>
        ) : null}
      </main>
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen px-4 py-6">{children}</div>;
}

function RepoHeader(props: { repo: RepoSummary; details: RepositoryDetails | null }) {
  const d = props.details;
  return (
    <div className="rounded-2xl border border-[var(--line)] bg-white/80 p-4 shadow-sm">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold">{props.repo.name}</h2>
            {d?.isLinkedWorktree ? <Badge label="Linked worktree" tone="info" /> : <Badge label="Main worktree" tone="neutral" />}
            {d?.shallow ? <Badge label="Shallow clone" tone="warn" /> : null}
          </div>
          <p className="mt-1 text-sm text-[var(--muted)] mono break-all">{props.repo.root}</p>
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          <InfoPill label="HEAD" value={d?.head?.branch ?? (d?.head?.detached ? 'Detached HEAD' : '—')} />
          <InfoPill label="Default" value={d?.defaultBranch?.name ?? 'Unknown'} />
          <InfoPill label="Last scan" value={d?.lastScanAt ? new Date(d.lastScanAt).toLocaleString() : 'Not yet scanned'} />
        </div>
      </div>
    </div>
  );
}

function InfoPill(props: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-[var(--line)] bg-slate-50 px-3 py-2">
      <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--muted)]">{props.label}</div>
      <div className="mt-0.5 text-sm font-medium text-[var(--ink)]">{props.value}</div>
    </div>
  );
}

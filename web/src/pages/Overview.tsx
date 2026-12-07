import { useCallback, useEffect, useState } from 'react';
import { Play, RefreshCw } from 'lucide-react';
import { api, ApiRequestError, type ScanReport } from '../api';
import { Card, EmptyState, ErrorState, Loading, SeverityBadge, StatCard, SyncBadge, Badge, formatDate, shortOid } from '../components/ui';

export function OverviewPage(props: { repoId: string; refreshKey: number }) {
  const [report, setReport] = useState<ScanReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);

  const load = useCallback(async (forceScan: boolean) => {
    if (forceScan) setScanning(true); else setLoading(true);
    setError(null);
    try {
      const data = forceScan ? await api.runScan(props.repoId) : await api.scan(props.repoId);
      setReport(data);
    } catch (e) {
      if (e instanceof ApiRequestError) setError({ message: e.message, hint: e.hint });
      else setError({ message: e instanceof Error ? e.message : String(e) });
    } finally {
      setLoading(false);
      setScanning(false);
    }
  }, [props.repoId]);

  useEffect(() => { void load(false); }, [load, props.refreshKey]);

  if (loading) return <Loading label="Loading scan overview…" />;
  if (error) return <ErrorState message={error.message} hint={error.hint} />;
  if (!report) return <EmptyState title="No scan data" detail="Run a scan to see repository intelligence." />;

  const wt = report.workingTree;
  const findings = report.findings;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold">Overview</h3>
          <p className="text-sm text-[var(--muted)]">
            Generated {formatDate(report.generatedAt)} · {report.durationMs} ms · {report.complete ? 'Complete' : 'Partial scan'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load(true)}
          disabled={scanning}
          className="inline-flex items-center gap-2 rounded-lg bg-[var(--brand)] px-4 py-2 text-sm font-medium text-white shadow-sm hover:opacity-95 disabled:opacity-60"
        >
          {scanning ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
          {scanning ? 'Scanning…' : 'Run scan'}
        </button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="HEAD" value={report.head.branch ?? (report.head.detached ? 'Detached' : 'Unborn')} detail={report.head.oid ? `@ ${shortOid(report.head.oid)}` : 'No commits yet'} />
        <StatCard label="Working tree" value={wt.clean ? 'Clean' : 'Dirty'} tone={wt.clean ? 'good' : 'warn'} detail={`${wt.counts.staged} staged · ${wt.counts.unstaged} unstaged · ${wt.counts.untracked} untracked`} />
        <StatCard label="Branches" value={report.branchesAnalyzed} detail={`${report.branchesSkipped} skipped${report.defaultBranch.name ? ` · default ${report.defaultBranch.name}` : ''}`} />
        <StatCard
          label="Findings"
          value={findings.length}
          tone={findings.some((f) => f.severity === 'critical') ? 'bad' : findings.some((f) => f.severity === 'warning') ? 'warn' : 'good'}
          detail={`${findings.filter((f) => f.severity === 'critical').length} critical · ${findings.filter((f) => f.severity === 'warning').length} warning`}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
        <Card title="Findings" action={<Badge label={`${findings.length} total`} tone={findings.length ? 'warn' : 'good'} />}>
          {findings.length === 0 ? (
            <EmptyState title="No findings" detail="RepoSense did not detect notable risks in this scan." />
          ) : (
            <ul className="space-y-3">
              {findings.map((f, i) => (
                <li key={`${f.code}-${i}`} className="rounded-xl border border-[var(--line)] bg-slate-50/60 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <SeverityBadge severity={f.severity} />
                    <span className="text-xs font-medium uppercase tracking-[0.08em] text-[var(--muted)]">{f.code.replaceAll('_', ' ')}</span>
                    <span className="text-xs text-[var(--muted)]">· {f.subject.type}: {f.subject.name}</span>
                  </div>
                  <p className="mt-2 text-sm text-[var(--ink)]">{f.message}</p>
                  {f.suggestion ? (
                    <p className="mt-2 text-xs text-[var(--muted)]">
                      <span className="font-medium">Suggestion ({f.suggestion.kind}):</span>{' '}
                      <span className="mono">{f.suggestion.command}</span>
                      {f.suggestion.description ? ` — ${f.suggestion.description}` : ''}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="space-y-5">
          <Card title="Repository state">
            <dl className="space-y-3 text-sm">
              <Row label="Default branch" value={report.defaultBranch.name ?? 'Unknown'} />
              <Row label="Default source" value={`${report.defaultBranch.source} (${report.defaultBranch.confidence} confidence)`} />
              <Row label="Operation" value={report.operation.state === 'none' ? 'None' : `${report.operation.state}${report.operation.detail ? `: ${report.operation.detail}` : ''}`} />
              <Row label="Remote freshness" value={formatFreshness(report.remoteFreshness)} />
              <Row label="Worktrees" value={String(report.worktrees.length)} />
              <Row label="Remotes" value={report.remotes.length ? report.remotes.map((r) => r.name).join(', ') : 'None'} />
            </dl>
          </Card>

          <Card title="Upstream / base">
            {report.head.upstream ? (
              <div className="space-y-3 text-sm">
                <Row label="Upstream" value={report.head.upstream.name ?? 'None'} />
                <Row label="Upstream state" value={report.head.upstream.state} />
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[var(--muted)]">Sync</span>
                  {report.head.upstream.sync ? <SyncBadge status={report.head.upstream.sync.status} /> : <Badge label="No sync" tone="neutral" />}
                </div>
                {report.head.upstream.sync ? (
                  <p className="text-xs text-[var(--muted)]">Ahead {report.head.upstream.sync.ahead} · Behind {report.head.upstream.sync.behind}</p>
                ) : null}
              </div>
            ) : (
              <EmptyState title="No upstream info" detail="This HEAD has no upstream tracking data." />
            )}
          </Card>
        </div>
      </div>

      {report.session ? (
        <Card title="Since last session">
          <SessionSummary status={report.session.status} summary={report.session.summary} notes={report.session.notes} />
        </Card>
      ) : null}
    </div>
  );
}

function Row(props: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="text-[var(--muted)]">{props.label}</dt>
      <dd className="text-right font-medium text-[var(--ink)]">{props.value}</dd>
    </div>
  );
}

function formatFreshness(f: { state: string; lastFetchAt: string | null; ageHours: number | null }): string {
  if (f.state === 'unknown') return 'Unknown (no fetch data)';
  const age = f.ageHours == null ? '' : ` · ${f.ageHours.toFixed(1)}h ago`;
  return `${f.state}${age}`;
}

function SessionSummary(props: { status: string; summary?: { refsAdvanced: number; refsAdded: number; refsDeleted: number; refsRewritten: number; newlyMerged: string[] } | undefined; notes?: string[] | undefined }) {
  if (props.status === 'no-baseline') return <EmptyState title="No baseline yet" detail="A future scan can compare against this session baseline." />;
  if (props.status === 'unavailable') return <EmptyState title="Session comparison unavailable" detail={props.notes?.[0] ?? 'Session storage was not available.'} />;
  if (!props.summary) return <EmptyState title="No session diff" detail="No comparison details were recorded." />;
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5 text-sm">
      <Metric label="Advanced refs" value={props.summary.refsAdvanced} />
      <Metric label="Added refs" value={props.summary.refsAdded} />
      <Metric label="Deleted refs" value={props.summary.refsDeleted} />
      <Metric label="Rewritten refs" value={props.summary.refsRewritten} />
      <div className="rounded-lg bg-slate-50 p-3">
        <div className="text-xs uppercase tracking-[0.08em] text-[var(--muted)]">Newly merged</div>
        <div className="mt-1 font-medium">{props.summary.newlyMerged.length ? props.summary.newlyMerged.join(', ') : 'None'}</div>
      </div>
    </div>
  );
}

function Metric(props: { label: string; value: number }) {
  return (
    <div className="rounded-lg bg-slate-50 p-3">
      <div className="text-xs uppercase tracking-[0.08em] text-[var(--muted)]">{props.label}</div>
      <div className="mt-1 text-lg font-semibold text-[var(--ink)]">{props.value}</div>
    </div>
  );
}

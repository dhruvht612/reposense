import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiRequestError, type BranchesReport } from '../api';
import { Badge, Card, EmptyState, ErrorState, Loading, SyncBadge, formatAgeDays, shortOid } from '../components/ui';

export function BranchesPage(props: { repoId: string; refreshKey: number }) {
  const [report, setReport] = useState<BranchesReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);
  const [filter, setFilter] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await api.branches(props.repoId));
    } catch (e) {
      if (e instanceof ApiRequestError) setError({ message: e.message, hint: e.hint });
      else setError({ message: e instanceof Error ? e.message : String(e) });
    } finally {
      setLoading(false);
    }
  }, [props.repoId]);

  useEffect(() => { void load(); }, [load, props.refreshKey]);

  const branches = useMemo(() => {
    const all = report?.branches ?? [];
    const q = filter.trim().toLowerCase();
    if (!q) return all;
    return all.filter((b) => b.name.toLowerCase().includes(q) || (b.upstream.name ?? '').toLowerCase().includes(q));
  }, [report, filter]);

  if (loading) return <Loading label="Loading branches…" />;
  if (error) return <ErrorState message={error.message} hint={error.hint} />;
  if (!report) return <EmptyState title="No branch data" />;

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h3 className="text-lg font-semibold">Branches</h3>
          <p className="text-sm text-[var(--muted)]">
            {report.branchesAnalyzed} analyzed · {report.branchesSkipped} skipped · default {report.defaultBranch.name ?? 'unknown'}
          </p>
        </div>
        <label className="text-sm text-[var(--muted)]">
          <span className="mb-1 block font-medium">Filter</span>
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Search branch name..."
            className="w-full rounded-lg border border-[var(--line)] bg-white px-3 py-2 text-sm text-[var(--ink)] shadow-sm outline-none focus:border-[var(--brand)] sm:w-72"
          />
        </label>
      </div>

      <Card title="Local branches" action={<Badge label={`${branches.length} shown`} tone="neutral" />}>
        {branches.length === 0 ? (
          <EmptyState title="No matching branches" detail={filter ? 'Try a different filter.' : 'No local branches were found.'} />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="text-xs uppercase tracking-[0.08em] text-[var(--muted)]">
                <tr className="border-b border-[var(--line)]">
                  <th className="px-2 py-2 font-medium">Branch</th>
                  <th className="px-2 py-2 font-medium">Upstream</th>
                  <th className="px-2 py-2 font-medium">Upstream sync</th>
                  <th className="px-2 py-2 font-medium">Base sync</th>
                  <th className="px-2 py-2 font-medium">Tip</th>
                  <th className="px-2 py-2 font-medium">Flags</th>
                </tr>
              </thead>
              <tbody>
                {branches.map((b) => (
                  <tr key={b.ref} className="border-b border-slate-100 align-top">
                    <td className="px-2 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-[var(--ink)]">{b.name}</span>
                        {b.isCurrent ? <Badge label="Current" tone="info" /> : null}
                      </div>
                      <div className="mt-1 text-xs text-[var(--muted)] mono">{shortOid(b.oid)}</div>
                      {b.checkedOutIn ? <div className="mt-1 text-xs text-[var(--muted)]">Checked out in: {b.checkedOutIn}</div> : null}
                    </td>
                    <td className="px-2 py-3">
                      <div>{b.upstream.name ?? '—'}</div>
                      <div className="mt-1 text-xs text-[var(--muted)]">State: {b.upstream.state}</div>
                    </td>
                    <td className="px-2 py-3">
                      {b.upstream.sync ? (
                        <div className="space-y-1">
                          <SyncBadge status={b.upstream.sync.status} />
                          <div className="text-xs text-[var(--muted)]">+{b.upstream.sync.ahead} / -{b.upstream.sync.behind}</div>
                        </div>
                      ) : <span className="text-[var(--muted)]">—</span>}
                    </td>
                    <td className="px-2 py-3">
                      {b.base ? (
                        <div className="space-y-1">
                          {b.base.sync ? <SyncBadge status={b.base.sync.status} /> : <Badge label="Unknown" tone="neutral" />}
                          <div className="text-xs text-[var(--muted)]">{b.base.ref}</div>
                          {b.base.sync ? <div className="text-xs text-[var(--muted)]">+{b.base.sync.ahead} / -{b.base.sync.behind}</div> : null}
                        </div>
                      ) : <span className="text-[var(--muted)]">—</span>}
                    </td>
                    <td className="px-2 py-3 text-[var(--muted)]">
                      <div>{formatAgeDays(b.ageDays)} old</div>
                    </td>
                    <td className="px-2 py-3">
                      <div className="flex flex-wrap gap-1.5">
                        {b.stale ? <Badge label="Stale" tone="warn" /> : <Badge label="Active" tone="good" />}
                        {b.mergedIntoDefault === true ? <Badge label="Merged into default" tone="info" /> : null}
                        {b.mergedIntoDefault === false ? <Badge label="Not merged" tone="neutral" /> : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {report.findings.length > 0 ? (
        <Card title="Branch findings">
          <ul className="space-y-2 text-sm">
            {report.findings.map((f, i) => (
              <li key={`${f.code}-${i}`} className="flex flex-wrap items-start gap-2 rounded-lg bg-slate-50 px-3 py-2">
                <Badge label={f.severity} tone={f.severity === 'critical' ? 'bad' : f.severity === 'warning' ? 'warn' : 'info'} />
                <span className="text-[var(--ink)]">{f.message}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}

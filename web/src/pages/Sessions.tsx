import { useCallback, useEffect, useState } from 'react';
import { api, ApiRequestError, type SessionsResponse } from '../api';
import { Badge, Card, EmptyState, ErrorState, Loading, formatDate, shortOid } from '../components/ui';

export function SessionsPage(props: { repoId: string; refreshKey: number }) {
  const [data, setData] = useState<SessionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.sessions(props.repoId));
    } catch (e) {
      if (e instanceof ApiRequestError) setError({ message: e.message, hint: e.hint });
      else setError({ message: e instanceof Error ? e.message : String(e) });
    } finally {
      setLoading(false);
    }
  }, [props.repoId]);

  useEffect(() => { void load(); }, [load, props.refreshKey]);

  if (loading) return <Loading label="Loading sessions and scans…" />;
  if (error) return <ErrorState message={error.message} hint={error.hint} />;
  if (!data) return <EmptyState title="No session data" />;

  const diffsByScan = new Map((data.diffs ?? []).map((d) => [d.scanId, d]));

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-lg font-semibold">Sessions</h3>
        <p className="text-sm text-[var(--muted)]">
          Recorded scan snapshots for this worktree. Session history depends on local RepoSense storage.
        </p>
      </div>

      {data.error ? <ErrorState title="Session storage note" message={data.error} /> : null}

      <div className="grid gap-5 xl:grid-cols-[1fr_1.4fr]">
        <Card title="Sessions" action={<Badge label={`${data.sessions.length} sessions`} tone="neutral" />}>
          {data.sessions.length === 0 ? (
            <EmptyState title="No sessions recorded" detail="Run a scan with recording enabled to build session history." />
          ) : (
            <ul className="space-y-3">
              {data.sessions.map((s) => (
                <li key={s.id} className="rounded-xl border border-[var(--line)] bg-slate-50/70 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-[var(--ink)]">{s.label || 'Session'}</span>
                    <Badge label={s.source ?? 'unknown source'} tone="info" />
                  </div>
                  <div className="mt-2 text-sm text-[var(--muted)]">Started: {formatDate(s.startedAt)}</div>
                  <div className="text-sm text-[var(--muted)]">Ended: {s.endedAt ? formatDate(s.endedAt) : '—'}</div>
                  <div className="mt-2 text-xs text-[var(--muted)] mono break-all">{s.id}</div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Recorded scans" action={<Badge label={`${data.scans.length} scans`} tone="neutral" />}>
          {data.scans.length === 0 ? (
            <EmptyState title="No scans recorded" detail="The dashboard can scan live, but no stored snapshots were found for this worktree." />
          ) : (
            <div className="space-y-3">
              {data.scans.map((scan) => {
                const diff = diffsByScan.get(scan.id);
                return (
                  <article key={scan.id} className="rounded-xl border border-[var(--line)] bg-white p-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-[var(--ink)]">{scan.headBranch ?? '(detached/unknown HEAD)'}</span>
                          <Badge label={scan.complete ? 'Complete' : 'Partial'} tone={scan.complete ? 'good' : 'warn'} />
                          {scan.trigger ? <Badge label={scan.trigger} tone="neutral" /> : null}
                        </div>
                        <div className="mt-1 text-sm text-[var(--muted)]">
                          {formatDate(scan.startedAt)} · {scan.durationMs ?? 0} ms · {shortOid(scan.headOid)}
                        </div>
                      </div>
                      <div className="text-xs text-[var(--muted)] mono break-all sm:text-right">{scan.id}</div>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-2 text-xs">
                      <Badge label={`staged ${scan.stagedCount ?? 0}`} tone={scan.stagedCount ? 'warn' : 'neutral'} />
                      <Badge label={`unstaged ${scan.unstagedCount ?? 0}`} tone={scan.unstagedCount ? 'warn' : 'neutral'} />
                      <Badge label={`untracked ${scan.untrackedCount ?? 0}`} tone={scan.untrackedCount ? 'info' : 'neutral'} />
                      <Badge label={`conflicts ${scan.conflictedCount ?? 0}`} tone={scan.conflictedCount ? 'bad' : 'neutral'} />
                    </div>

                    {diff ? (
                      <div className="mt-3 rounded-lg bg-slate-50 px-3 py-3 text-sm">
                        <div className="flex items-center gap-2">
                          <span className="font-medium">Diff vs previous scan</span>
                          <Badge label={diff.session.status} tone={diff.session.status === 'compared' ? 'good' : 'neutral'} />
                        </div>
                        {diff.session.status === 'compared' && diff.session.summary ? (
                          <p className="mt-2 text-[var(--muted)]">
                            +{diff.session.summary.refsAdded} added · {diff.session.summary.refsAdvanced} advanced · {diff.session.summary.refsDeleted} deleted · {diff.session.summary.refsRewritten} rewritten
                            {diff.session.summary.newlyMerged.length ? ` · merged: ${diff.session.summary.newlyMerged.join(', ')}` : ''}
                          </p>
                        ) : (
                          <p className="mt-2 text-[var(--muted)]">{diff.session.notes?.[0] ?? 'No previous baseline to compare.'}</p>
                        )}
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

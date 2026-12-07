import { useCallback, useEffect, useState } from 'react';
import { api, ApiRequestError, type CommitDetail, type HistoryReport } from '../api';
import { Badge, Card, EmptyState, ErrorState, Loading, formatDate, shortOid } from '../components/ui';

export function HistoryPage(props: { repoId: string; refreshKey: number }) {
  const [report, setReport] = useState<HistoryReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<CommitDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await api.commits(props.repoId, { limit: 50, all: false }));
    } catch (e) {
      if (e instanceof ApiRequestError) setError({ message: e.message, hint: e.hint });
      else setError({ message: e instanceof Error ? e.message : String(e) });
    } finally {
      setLoading(false);
    }
  }, [props.repoId]);

  useEffect(() => { void load(); }, [load, props.refreshKey]);

  useEffect(() => {
    if (!selected) { setDetail(null); return; }
    let cancelled = false;
    setDetailLoading(true);
    void (async () => {
      try {
        const d = await api.commit(props.repoId, selected);
        if (!cancelled) setDetail(d);
      } catch {
        if (!cancelled) setDetail(null);
      } finally {
        if (!cancelled) setDetailLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [props.repoId, selected]);

  if (loading) return <Loading label="Loading commit history." />;
  if (error) return <ErrorState message={error.message} hint={error.hint} />;
  if (!report) return <EmptyState title="No history data" />;

  const commits = report.history.commits;

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-lg font-semibold">History</h3>
        <p className="text-sm text-[var(--muted)]">
          Recent commits on {report.history.ref ?? 'HEAD'}{report.history.truncated ? ' (truncated)' : ''}.
        </p>
      </div>

      <div className="grid gap-5 xl:grid-cols-[1.5fr_1fr]">
        <Card title="Recent commits" action={<Badge label={`${commits.length} shown`} tone="neutral" />}>
          {commits.length === 0 ? <EmptyState title="No commits found" detail="This repository may be unborn or the ref has no commits." /> : (
            <ul className="divide-y divide-slate-100">
              {commits.map((c) => (
                <li key={c.oid}>
                  <button
                    type="button"
                    onClick={() => setSelected(c.oid)}
                    className={`w-full rounded-lg px-2 py-3 text-left hover:bg-slate-50 ${selected === c.oid ? 'bg-[var(--brand-soft)]' : ''}`}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="mono text-xs text-[var(--muted)]">{shortOid(c.oid)}</span>
                      <span className="font-medium text-[var(--ink)]">{c.subject}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-3 text-xs text-[var(--muted)]">
                      <span>{c.authorName ?? 'Unknown author'}</span>
                      <span>{formatDate(c.authoredAt ?? c.committedAt)}</span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Commit details">
          {!selected ? <EmptyState title="Select a commit" detail="Choose a commit to inspect its metadata and file changes." /> : null}
          {selected && detailLoading ? <Loading label="Loading commit details." /> : null}
          {selected && !detailLoading && detail ? (
            <div className="space-y-4 text-sm">
              <div>
                <div className="mono text-xs text-[var(--muted)]">{detail.commit.oid}</div>
                <div className="mt-1 font-medium">{detail.commit.subject}</div>
              </div>
              <dl className="space-y-2">
                <Row label="Author" value={detail.commit.authorName ?? '-'} />
                <Row label="Authored" value={formatDate(detail.commit.authoredAt)} />
                <Row label="Committed" value={formatDate(detail.commit.committedAt)} />
                <Row label="Parents" value={detail.parents.length ? detail.parents.map(shortOid).join(', ') : 'None'} />
                <Row label="Files changed" value={String(detail.commit.stats?.files ?? detail.files.length)} />
                <Row label="Insertions" value={String(detail.commit.stats?.insertions ?? 0)} />
                <Row label="Deletions" value={String(detail.commit.stats?.deletions ?? 0)} />
              </dl>
              <div>
                <div className="mb-2 text-xs font-medium uppercase tracking-[0.08em] text-[var(--muted)]">Files</div>
                {detail.files.length === 0 ? <p className="text-sm text-[var(--muted)]">No file details available.</p> : (
                  <ul className="space-y-1">
                    {detail.files.slice(0, 100).map((f) => (
                      <li key={`${f.status}-${f.path}`} className="flex items-center justify-between gap-3 rounded bg-slate-50 px-2 py-1.5">
                        <span className="mono text-xs break-all">{f.path}{f.previousPath ? ` (from ${f.previousPath})` : ''}</span>
                        <Badge label={f.status} tone={f.status === 'added' ? 'good' : f.status === 'deleted' ? 'bad' : f.status === 'modified' ? 'warn' : 'neutral'} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : null}
          {selected && !detailLoading && !detail ? <EmptyState title="Commit not loaded" detail="The commit details could not be loaded." /> : null}
        </Card>
      </div>
    </div>
  );
}

function Row(props: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="text-[var(--muted)]">{props.label}</dt>
      <dd className="text-right font-medium text-[var(--ink)] break-all">{props.value}</dd>
    </div>
  );
}

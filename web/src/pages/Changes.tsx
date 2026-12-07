import { useCallback, useEffect, useState } from 'react';
import { api, ApiRequestError, type ChangesResponse } from '../api';
import { Badge, Card, EmptyState, ErrorState, Loading, shortOid } from '../components/ui';

export function ChangesPage(props: { repoId: string; refreshKey: number }) {
  const [data, setData] = useState<ChangesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.changes(props.repoId));
    } catch (e) {
      if (e instanceof ApiRequestError) setError({ message: e.message, hint: e.hint });
      else setError({ message: e instanceof Error ? e.message : String(e) });
    } finally {
      setLoading(false);
    }
  }, [props.repoId]);

  useEffect(() => { void load(); }, [load, props.refreshKey]);

  if (loading) return <Loading label="Loading working tree changes…" />;
  if (error) return <ErrorState message={error.message} hint={error.hint} />;
  if (!data) return <EmptyState title="No change data" />;

  const wt = data.workingTree;

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-lg font-semibold">Changes</h3>
        <p className="text-sm text-[var(--muted)]">
          Working tree vs HEAD, plus comparison against the default base when available.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Summary label="Staged" value={wt.counts.staged} tone={wt.counts.staged ? 'warn' : 'neutral'} />
        <Summary label="Unstaged" value={wt.counts.unstaged} tone={wt.counts.unstaged ? 'warn' : 'neutral'} />
        <Summary label="Untracked" value={wt.counts.untracked} tone={wt.counts.untracked ? 'info' : 'neutral'} />
        <Summary label="Conflicted" value={wt.counts.conflicted} tone={wt.counts.conflicted ? 'bad' : 'neutral'} />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <Card title="Working tree state" action={<Badge label={wt.clean ? 'Clean' : 'Dirty'} tone={wt.clean ? 'good' : 'warn'} />}>
          <div className="space-y-4">
            <div className="text-sm text-[var(--muted)]">
              HEAD: {data.head.branch ?? (data.head.detached ? 'Detached' : 'Unborn')} {data.head.oid ? `@ ${shortOid(data.head.oid)}` : ''}
              {' · '}Operation: {data.operation.state}
            </div>

            <FileGroup title="Staged files" files={wt.staged} empty="No staged files." />
            <FileGroup title="Unstaged files" files={wt.unstaged} empty="No unstaged files." />
            <PathGroup title="Untracked files" paths={wt.untracked} empty={wt.untrackedScanned ? 'No untracked files.' : 'Untracked files were not scanned.'} />
            <PathGroup title="Conflicted files" paths={wt.conflicted} empty="No conflicts." />
            {wt.truncated ? <p className="text-xs text-amber-700">File lists were truncated by the configured limit.</p> : null}
          </div>
        </Card>

        <Card title="Compared to default base" action={data.baseComparison ? <Badge label={data.baseComparison.baseRef} tone="info" /> : undefined}>
          {!data.baseComparison ? (
            <EmptyState title="No base comparison" detail="A default-branch comparison is not available (missing base ref or unborn HEAD)." />
          ) : (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3 text-sm">
                <Mini label="Files" value={data.baseComparison.totals.files} />
                <Mini label="Insertions" value={data.baseComparison.totals.insertions} />
                <Mini label="Deletions" value={data.baseComparison.totals.deletions} />
              </div>
              <div className="text-sm text-[var(--muted)]">
                Merge base: <span className="mono">{data.baseComparison.mergeBase ? shortOid(data.baseComparison.mergeBase) : 'none'}</span>
              </div>
              {data.baseComparison.files.length === 0 ? (
                <EmptyState title="No differences" detail="HEAD matches the base comparison ref for tracked file changes." />
              ) : (
                <ul className="max-h-[480px] space-y-2 overflow-auto pr-1">
                  {data.baseComparison.files.map((f, i) => (
                    <li key={`${f.path}-${i}`} className="rounded-lg border border-[var(--line)] bg-slate-50 px-3 py-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge label={f.status} tone={statusTone(f.status)} />
                        <span className="mono text-xs text-[var(--ink)] break-all">{f.path}</span>
                      </div>
                      {f.previousPath ? <div className="mt-1 text-xs text-[var(--muted)] mono break-all">from {f.previousPath}</div> : null}
                      <div className="mt-1 text-xs text-[var(--muted)]">+{f.insertions ?? 0} / -{f.deletions ?? 0}</div>
                    </li>
                  ))}
                </ul>
              )}
              {data.baseComparison.truncated ? <p className="text-xs text-amber-700">Comparison file list was truncated.</p> : null}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

function Summary(props: { label: string; value: number; tone: 'neutral' | 'warn' | 'bad' | 'info' }) {
  const tone = {
    neutral: 'text-[var(--ink)]',
    warn: 'text-amber-700',
    bad: 'text-rose-700',
    info: 'text-sky-700',
  }[props.tone];
  return (
    <div className="rounded-2xl border border-[var(--line)] bg-white/90 p-4 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-[0.12em] text-[var(--muted)]">{props.label}</div>
      <div className={`mt-2 text-2xl font-semibold ${tone}`}>{props.value}</div>
    </div>
  );
}

function Mini(props: { label: string; value: number }) {
  return (
    <div className="rounded-lg bg-slate-50 p-3">
      <div className="text-xs uppercase tracking-[0.08em] text-[var(--muted)]">{props.label}</div>
      <div className="mt-1 text-lg font-semibold">{props.value}</div>
    </div>
  );
}

function FileGroup(props: { title: string; files: Array<{ path: string; previousPath?: string; status: string; insertions: number | null; deletions: number | null }>; empty: string }) {
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">{props.title}</h4>
        <Badge label={`${props.files.length}`} tone="neutral" />
      </div>
      {props.files.length === 0 ? <p className="text-sm text-[var(--muted)]">{props.empty}</p> : (
        <ul className="space-y-2">
          {props.files.map((f, i) => (
            <li key={`${f.path}-${i}`} className="rounded-lg border border-[var(--line)] bg-slate-50 px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge label={f.status} tone={statusTone(f.status)} />
                <span className="mono text-xs break-all">{f.path}</span>
              </div>
              {f.previousPath ? <div className="mt-1 text-xs text-[var(--muted)] mono break-all">from {f.previousPath}</div> : null}
              <div className="mt-1 text-xs text-[var(--muted)]">+{f.insertions ?? 0} / -{f.deletions ?? 0}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PathGroup(props: { title: string; paths: string[]; empty: string }) {
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">{props.title}</h4>
        <Badge label={`${props.paths.length}`} tone="neutral" />
      </div>
      {props.paths.length === 0 ? <p className="text-sm text-[var(--muted)]">{props.empty}</p> : (
        <ul className="space-y-1">
          {props.paths.map((p) => (
            <li key={p} className="rounded-md bg-slate-50 px-3 py-2 mono text-xs break-all">{p}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function statusTone(status: string): 'good' | 'warn' | 'bad' | 'info' | 'neutral' {
  switch (status) {
    case 'added': return 'good';
    case 'deleted': return 'bad';
    case 'modified': return 'warn';
    case 'renamed': return 'info';
    case 'unmerged': return 'bad';
    default: return 'neutral';
  }
}

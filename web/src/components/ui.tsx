import type { ReactNode } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';

export function Card(props: { title?: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-[var(--line)] bg-[var(--panel)] shadow-sm ${props.className ?? ''}`}>
      {(props.title || props.action) && (
        <header className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-3">
          {props.title ? <h2 className="text-sm font-semibold tracking-wide text-[var(--ink)]">{props.title}</h2> : <div />}
          {props.action}
        </header>
      )}
      <div className="p-4">{props.children}</div>
    </section>
  );
}

export function StatCard(props: { label: string; value: ReactNode; detail?: string; tone?: 'neutral' | 'good' | 'warn' | 'bad' }) {
  const tone = {
    neutral: 'text-[var(--ink)]',
    good: 'text-emerald-700',
    warn: 'text-amber-700',
    bad: 'text-rose-700',
  }[props.tone ?? 'neutral'];
  return (
    <div className="rounded-2xl border border-[var(--line)] bg-white/90 p-4 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-[0.12em] text-[var(--muted)]">{props.label}</div>
      <div className={`mt-2 text-2xl font-semibold ${tone}`}>{props.value}</div>
      {props.detail ? <div className="mt-1 text-sm text-[var(--muted)]">{props.detail}</div> : null}
    </div>
  );
}

export function Badge(props: { label: string; tone?: 'neutral' | 'good' | 'warn' | 'bad' | 'info' }) {
  const tone = {
    neutral: 'bg-slate-100 text-slate-700 border-slate-200',
    good: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    warn: 'bg-amber-50 text-amber-800 border-amber-200',
    bad: 'bg-rose-50 text-rose-800 border-rose-200',
    info: 'bg-sky-50 text-sky-800 border-sky-200',
  }[props.tone ?? 'neutral'];
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${tone}`}>
      {props.label}
    </span>
  );
}

export function SeverityBadge({ severity }: { severity: 'info' | 'warning' | 'critical' }) {
  const map = {
    info: { label: 'Info', tone: 'info' as const },
    warning: { label: 'Warning', tone: 'warn' as const },
    critical: { label: 'Critical', tone: 'bad' as const },
  };
  const v = map[severity];
  return <Badge label={v.label} tone={v.tone} />;
}

export function SyncBadge({ status }: { status: 'synchronized' | 'ahead' | 'behind' | 'diverged' | 'unrelated' }) {
  const map = {
    synchronized: { label: 'Synchronized', tone: 'good' as const },
    ahead: { label: 'Ahead', tone: 'info' as const },
    behind: { label: 'Behind', tone: 'warn' as const },
    diverged: { label: 'Diverged', tone: 'bad' as const },
    unrelated: { label: 'Unrelated', tone: 'bad' as const },
  };
  const v = map[status];
  return <Badge label={v.label} tone={v.tone} />;
}

export function Loading(props: { label?: string }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-dashed border-[var(--line)] bg-white/70 px-4 py-6 text-[var(--muted)]">
      <Loader2 className="h-5 w-5 animate-spin text-[var(--brand)]" />
      <span>{props.label ?? 'Loading…'}</span>
    </div>
  );
}

export function ErrorState(props: { title?: string; message: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-4 text-rose-900">
      <div className="flex items-start gap-3">
        <AlertCircle className="mt-0.5 h-5 w-5 flex-none" />
        <div>
          <div className="font-semibold">{props.title ?? 'Something went wrong'}</div>
          <div className="mt-1 text-sm">{props.message}</div>
          {props.hint ? <div className="mt-2 text-sm text-rose-800">Hint: {props.hint}</div> : null}
        </div>
      </div>
    </div>
  );
}

export function EmptyState(props: { title: string; detail?: string }) {
  return (
    <div className="rounded-xl border border-dashed border-[var(--line)] bg-slate-50/70 px-4 py-8 text-center">
      <div className="font-medium text-[var(--ink)]">{props.title}</div>
      {props.detail ? <div className="mt-1 text-sm text-[var(--muted)]">{props.detail}</div> : null}
    </div>
  );
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString();
}

export function shortOid(oid: string | null | undefined): string {
  if (!oid) return '—';
  return oid.slice(0, 8);
}

export function formatAgeDays(days: number): string {
  if (days === 0) return 'today';
  if (days === 1) return '1 day';
  return `${days} days`;
}

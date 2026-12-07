import type { Report, Finding, FileChange, Commit } from '../schemas/report.js';
import { freshnessPhrase, agePhrase } from '../core/findings.js';
import { redact, sanitize } from '../schemas/text.js';

function s(value: string | null | undefined): string {
  return sanitize(redact(value ?? ''));
}

function pad(label: string, width = 14): string {
  return (label + ' '.repeat(width)).slice(0, width);
}

function line(label: string, value: string): string {
  return `${pad(label)} ${value}`;
}

function fileLine(change: FileChange): string {
  const code = change.status === 'added' ? 'A' : change.status === 'deleted' ? 'D' : change.status === 'modified' ? 'M' : change.status === 'renamed' ? 'R' : change.status === 'copied' ? 'C' : change.status === 'type-changed' ? 'T' : 'U';
  const stats = (change.insertions != null || change.deletions != null) ? `  +${change.insertions ?? 0} -${change.deletions ?? 0}` : '';
  const prev = change.previousPath ? ` (from ${s(change.previousPath)})` : '';
  return `  ${code}  ${s(change.path)}${prev}${stats}`;
}

function findingLine(f: Finding): string {
  return `  ${f.severity.padEnd(8)} ${s(f.message)}`;
}

function commitLine(c: Commit): string {
  const when = c.committedAt ? c.committedAt.slice(0, 10) : '';
  return `  ${s(c.shortOid)}  ${when}  ${s(c.subject)}`;
}

function freshness(report: { remoteFreshness: { lastFetchAt: string | null; ageHours: number | null; state: string } }): string {
  const f = report.remoteFreshness;
  if (f.state === 'unknown') return 'last fetch time unknown';
  const age = f.ageHours == null ? 'unknown age' : agePhrase(f.ageHours);
  return `last fetched ${age} (${f.state})`;
}

export function formatTerminal(report: Report): string {
  const lines: string[] = [];
  lines.push(`RepoSense ${report.command}  ${s(report.repository.name)}  ${s(report.generatedAt)}`);
  lines.push(line('Repository', s(report.repository.root)));
  const head = `${report.head.branch ? s(report.head.branch) : '(detached)'} @ ${s(report.head.oid?.slice(0, 12) ?? 'none')}${report.head.detached ? ' (detached)' : ''}${report.head.unborn ? ' (unborn)' : ''}`;
  lines.push(line('HEAD', head));
  if (report.head.upstream?.state === 'tracking' && report.head.upstream.sync) {
    const up = report.head.upstream;
    lines.push(line('Upstream', `${s(up.name ?? '')}: ${up.sync?.status} (+${up.sync?.ahead ?? 0}/-${up.sync?.behind ?? 0}), ${freshnessPhrase(report.command === 'scan' || report.command === 'status' || report.command === 'branches' || report.command === 'compare' ? report.remoteFreshness : { lastFetchAt: null, ageHours: null, state: 'unknown', basis: 'FETCH_HEAD' })}`));
  }

  if (report.command === 'scan' || report.command === 'status') {
    lines.push(line('Operation', `${s(report.operation.state)}${report.operation.detail ? ` (${s(report.operation.detail)})` : ''}`));
    const wt = report.workingTree;
    lines.push(line('Working tree', `${wt.counts.staged} staged, ${wt.counts.unstaged} unstaged, ${wt.counts.untracked} untracked, ${wt.counts.conflicted} conflicted`));
  }

  if ('defaultBranch' in report) {
    lines.push(line('Default', `${s(report.defaultBranch.name ?? 'unknown')} (${s(report.defaultBranch.source)}, ${s(report.defaultBranch.confidence)})`));
  }
  if ('remoteFreshness' in report) {
    lines.push(line('Remote data', freshness(report)));
  }

  if ('findings' in report && report.findings) {
    lines.push('');
    lines.push('FINDINGS');
    if (report.findings.length === 0) lines.push('  info      no findings');
    else for (const f of report.findings) lines.push(findingLine(f));
  }

  if (report.command === 'scan') {
    lines.push('');
    lines.push(`BRANCHES (${report.branches.length}${report.branchesSkipped ? ` shown, ${report.branchesSkipped} skipped` : ''})`);
    for (const b of report.branches.slice(0, 30)) {
      const mark = b.isCurrent ? '*' : ' ';
      const up = b.upstream.state === 'tracking' ? `${b.upstream.sync?.status ?? ''} +${b.upstream.sync?.ahead ?? 0}/-${b.upstream.sync?.behind ?? 0}` : b.upstream.state;
      const base = b.base?.sync ? `${b.base.sync.status} +${b.base.sync.ahead}/-${b.base.sync.behind}` : 'n/a';
      const notes = [b.stale ? `stale ${b.ageDays}d` : '', b.checkedOutIn ? `worktree ${s(b.checkedOutIn)}` : ''].filter(Boolean).join(', ');
      lines.push(`  ${mark} ${s(b.name).padEnd(24)} up:${up.padEnd(18)} base:${base.padEnd(18)} ${notes}`);
    }
    if (report.branches.length > 30) lines.push(`  ... ${report.branches.length - 30} more`);

    lines.push('');
    lines.push(`RECENT COMMITS (${report.recentCommits.length})`);
    for (const c of report.recentCommits) lines.push(commitLine(c));

    if (report.changesAgainstDefault) {
      const c = report.changesAgainstDefault;
      lines.push('');
      lines.push(`CHANGES VS ${s(c.baseRef)} (${c.totals.files} files, +${c.totals.insertions} -${c.totals.deletions})`);
      for (const f of c.files.slice(0, 20)) lines.push(fileLine(f));
      if (c.files.length > 20) lines.push(`  ... ${c.files.length - 20} more`);
    }
    if (report.session && report.session.status === 'compared') {
      lines.push('');
      lines.push('SINCE LAST SESSION');
      lines.push(`  baseline  ${s(report.session.baseline?.recordedAt ?? 'unknown')}`);
      const sum = report.session.summary;
      if (sum) lines.push(`  refs      advanced ${sum.refsAdvanced}, added ${sum.refsAdded}, deleted ${sum.refsDeleted}, rewritten ${sum.refsRewritten}`);
      if (report.session.newlyMerged?.length) lines.push(`  merged    ${report.session.newlyMerged.map(s).join(', ')}`);
    }
  }

  if (report.command === 'status') {
    lines.push('');
    lines.push('STAGED');
    if (report.workingTree.staged.length === 0) lines.push('  (none)'); else for (const f of report.workingTree.staged) lines.push(fileLine(f));
    lines.push('UNSTAGED');
    if (report.workingTree.unstaged.length === 0) lines.push('  (none)'); else for (const f of report.workingTree.unstaged) lines.push(fileLine(f));
    lines.push('UNTRACKED');
    if (report.workingTree.untracked.length === 0) lines.push('  (none)'); else for (const f of report.workingTree.untracked) lines.push(`  ?  ${s(f)}`);
  }

  if (report.command === 'branches') {
    lines.push('');
    lines.push(`BRANCHES (${report.branches.length})`);
    for (const b of report.branches) {
      const mark = b.isCurrent ? '*' : ' ';
      const up = b.upstream.state === 'tracking' ? `${b.upstream.sync?.status ?? ''} +${b.upstream.sync?.ahead ?? 0}/-${b.upstream.sync?.behind ?? 0}` : b.upstream.state;
      const base = b.base?.sync ? `${b.base.sync.status} +${b.base.sync.ahead}/-${b.base.sync.behind}` : 'n/a';
      const notes = [b.checkedOutIn ? `worktree ${s(b.checkedOutIn)}` : '', b.stale ? `stale ${b.ageDays}d` : '', b.mergedIntoDefault ? 'merged' : ''].filter(Boolean).join(', ');
      lines.push(`  ${mark} ${s(b.name).padEnd(24)} up:${up.padEnd(18)} base:${base.padEnd(18)} ${notes}`);
    }
    if (report.remoteOnlyBranches?.length) {
      lines.push('');
      lines.push('REMOTE-ONLY');
      for (const b of report.remoteOnlyBranches) lines.push(`    ${s(b.name)} ${s(b.oid.slice(0, 12))}`);
    }
  }

  if (report.command === 'compare') {
    const c = report.comparison;
    lines.push('');
    lines.push(line('Compare', `${s(c.head.input)} (${s(c.head.oid.slice(0, 12))}) vs ${s(c.base.input)} (${s(c.base.oid.slice(0, 12))})`));
    lines.push(line('Status', `${c.sync.status}: ${c.sync.ahead} ahead, ${c.sync.behind} behind`));
    lines.push(line('Merge base', s(c.mergeBase?.slice(0, 12) ?? 'none (unrelated)')));
    lines.push('');
    lines.push(`ONLY IN HEAD (${c.headOnlyCommits.total})`);
    for (const commit of c.headOnlyCommits.items) lines.push(commitLine(commit));
    if (c.headOnlyCommits.truncated) lines.push(`  ... ${c.headOnlyCommits.total - c.headOnlyCommits.items.length} more`);
    lines.push(`ONLY IN BASE (${c.baseOnlyCommits.total})`);
    for (const commit of c.baseOnlyCommits.items) lines.push(commitLine(commit));
    if (c.baseOnlyCommits.truncated) lines.push(`  ... ${c.baseOnlyCommits.total - c.baseOnlyCommits.items.length} more`);
    lines.push(`FILES (${c.totals.files}, +${c.totals.insertions} -${c.totals.deletions})`);
    for (const f of c.files) lines.push(fileLine(f));
  }

  if (report.command === 'history') {
    lines.push('');
    lines.push(`HISTORY ${s(report.history.ref ?? '(all local branches)')} (${report.history.commits.length}/${report.history.total})`);
    for (const c of report.history.commits) lines.push(commitLine(c));
    if (report.history.truncated) lines.push(`  ... ${report.history.total - report.history.commits.length} more`);
  }

  if (report.command === 'since-last-session') {
    lines.push('');
    lines.push('SESSION');
    if (report.session.status !== 'compared') {
      lines.push(`  ${s(report.session.status)}`);
      for (const note of report.session.notes ?? []) lines.push(`  ${s(note)}`);
    } else {
      lines.push(`  baseline  ${s(report.session.baseline?.recordedAt ?? 'unknown')}`);
      const sum = report.session.summary;
      if (sum) lines.push(`  refs      advanced ${sum.refsAdvanced}, added ${sum.refsAdded}, deleted ${sum.refsDeleted}, rewritten ${sum.refsRewritten}`);
      if (report.session.newlyMerged?.length) lines.push(`  merged    ${report.session.newlyMerged.map(s).join(', ')}`);
      for (const note of report.session.notes ?? []) lines.push(`  note      ${s(note)}`);
    }
  }

  if (report.scanErrors.length > 0) {
    lines.push('');
    lines.push('SCAN ERRORS');
    for (const e of report.scanErrors) lines.push(`  ${s(e.analyzer)}: ${s(e.code)} ${s(e.message)}`);
  }
  lines.push('');
  return `${lines.join('\n')}\n`;
}

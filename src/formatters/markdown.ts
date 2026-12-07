import type { Report, Finding, WorkingTree, FileChange, Commit } from '../schemas/report.js';
import { escapeMarkdown, redact, sanitize, stripUrlCredentials, truncate } from '../schemas/text.js';
import { freshnessPhrase, agePhrase } from '../core/findings.js';

function s(value: string | null | undefined): string {
  return sanitize(redact(value ?? ''));
}

function md(value: string | null | undefined): string {
  return escapeMarkdown(redact(value ?? ''));
}

function pathMd(value: string): string {
  return md(value);
}

function fmtNum(n: number | null | undefined): string {
  return n == null ? '?' : String(n);
}

function lineStats(changes: readonly FileChange[] | undefined): string {
  if (!changes || changes.length === 0) return '';
  let ins = 0;
  let del = 0;
  let known = false;
  for (const c of changes) {
    if (c.insertions != null) { ins += c.insertions; known = true; }
    if (c.deletions != null) { del += c.deletions; known = true; }
  }
  return known ? ` +${ins} -${del}` : '';
}

function workingTreeSummary(wt: WorkingTree): string {
  return `${wt.counts.staged} staged, ${wt.counts.unstaged} unstaged, ${wt.counts.untracked} untracked, ${wt.counts.conflicted} conflicted`;
}

function fileLine(change: FileChange): string {
  const code = change.status === 'added' ? 'A' : change.status === 'deleted' ? 'D' : change.status === 'modified' ? 'M' : change.status === 'renamed' ? 'R' : change.status === 'copied' ? 'C' : change.status === 'type-changed' ? 'T' : 'U';
  const stats = (change.insertions != null || change.deletions != null) ? `  +${change.insertions ?? 0} -${change.deletions ?? 0}` : '';
  const prev = change.previousPath ? ` (from ${pathMd(change.previousPath)})` : '';
  return `- ${code} ${pathMd(change.path)}${prev}${stats}`;
}

function findingLine(f: Finding): string {
  const prefix = f.severity === 'critical' ? '[critical]' : f.severity === 'warning' ? '[warning]' : '[info]';
  return `- ${prefix} ${md(f.message)}`;
}

function commitLine(c: Commit, includeStats = false): string {
  const when = c.committedAt ? c.committedAt.slice(0, 10) : '';
  const stats = includeStats && c.stats ? ` (${c.stats.files} files, +${c.stats.insertions} -${c.stats.deletions})` : '';
  return `- ${s(c.shortOid)} ${when} ${md(c.subject)}${stats}`;
}

function freshnessLine(state: { remoteFreshness: { lastFetchAt: string | null; ageHours: number | null; state: string } }): string {
  const f = state.remoteFreshness;
  if (f.state === 'unknown') return 'Remote data: last fetch time unknown.';
  const age = f.ageHours == null ? 'unknown age' : agePhrase(f.ageHours);
  return `Remote data: last fetched ${age} (${f.state}).`;
}

function header(report: Report): string[] {
  return [
    `# RepoSense ${md(report.command)}`,
    '',
    `- Repository: ${md(report.repository.name)} (${md(report.repository.root)})`,
    `- Generated: ${s(report.generatedAt)}`,
    `- HEAD: ${report.head.branch ? md(report.head.branch) : '(detached)'} @ ${s(report.head.oid?.slice(0, 12) ?? 'none')}${report.head.detached ? ' (detached)' : ''}${report.head.unborn ? ' (unborn)' : ''}`,
  ];
}

function scanMarkdown(report: Extract<Report, { command: 'scan' }>): string {
  const lines = header(report);
  lines.push(`- Default branch: ${md(report.defaultBranch.name ?? 'unknown')} (${md(report.defaultBranch.source)})`);
  lines.push(`- Operation: ${md(report.operation.state)}${report.operation.detail ? ` (${md(report.operation.detail)})` : ''}`);
  lines.push(`- Working tree: ${workingTreeSummary(report.workingTree)}`);
  lines.push(`- ${freshnessLine(report)}`);
  lines.push('');

  lines.push('## Findings');
  if (report.findings.length === 0) lines.push('- [info] No findings.');
  else for (const f of report.findings) lines.push(findingLine(f));
  lines.push('');

  lines.push(`## Branches (${report.branches.length}${report.branchesSkipped ? ` shown, ${report.branchesSkipped} skipped` : ''})`);
  if (report.branches.length === 0) lines.push('_No local branches analyzed._');
  else {
    lines.push('| Branch | Upstream | vs base | Age | Notes |');
    lines.push('|---|---|---|---:|---|');
    for (const b of report.branches) {
      const up = b.upstream.state === 'tracking' ? `${md(b.upstream.name ?? '')} ${md(b.upstream.sync?.status ?? '')} +${fmtNum(b.upstream.sync?.ahead)}/-${fmtNum(b.upstream.sync?.behind)}` : md(b.upstream.state);
      const base = b.base?.sync ? `${md(b.base.sync.status)} +${b.base.sync.ahead}/-${b.base.sync.behind}` : 'n/a';
      const notes = [b.isCurrent ? 'current' : '', b.checkedOutIn ? `worktree ${md(b.checkedOutIn)}` : '', b.stale ? 'stale' : '', b.mergedIntoDefault ? 'merged' : ''].filter(Boolean).join(', ');
      lines.push(`| ${b.isCurrent ? '*' : ''} ${md(b.name)} | ${up} | ${base} | ${b.ageDays}d | ${notes} |`);
    }
  }
  lines.push('');

  lines.push(`## Recent commits (${report.recentCommits.length})`);
  if (report.recentCommits.length === 0) lines.push('_No commits._');
  else for (const c of report.recentCommits) lines.push(commitLine(c, true));
  lines.push('');

  if (report.changesAgainstDefault) {
    const c = report.changesAgainstDefault;
    lines.push(`## Changes vs ${md(c.baseRef)}`);
    lines.push(`- Merge base: ${s(c.mergeBase?.slice(0, 12) ?? 'none')}`);
    lines.push(`- Files: ${c.totals.files}, +${c.totals.insertions} -${c.totals.deletions}${c.truncated ? ' (truncated)' : ''}`);
    for (const file of c.files.slice(0, 50)) lines.push(fileLine(file));
    if (c.files.length > 50) lines.push(`- ... ${c.files.length - 50} more`);
    lines.push('');
  }

  if (report.session) {
    lines.push('## Session');
    if (report.session.status !== 'compared') lines.push(`- ${md(report.session.status)}`);
    else {
      const sum = report.session.summary;
      lines.push(`- Baseline: ${s(report.session.baseline?.recordedAt ?? 'unknown')}`);
      if (sum) lines.push(`- Refs: +${sum.refsAdvanced} advanced, +${sum.refsAdded} added, -${sum.refsDeleted} deleted, ${sum.refsRewritten} rewritten`);
      if (report.session.newlyMerged?.length) lines.push(`- Newly merged: ${report.session.newlyMerged.map(md).join(', ')}`);
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

function statusMarkdown(report: Extract<Report, { command: 'status' }>): string {
  const lines = header(report);
  lines.push(`- Operation: ${md(report.operation.state)}${report.operation.detail ? ` (${md(report.operation.detail)})` : ''}`);
  lines.push(`- Working tree: ${workingTreeSummary(report.workingTree)}`);
  lines.push(`- ${freshnessLine(report)}`);
  lines.push('');
  lines.push('## Staged');
  if (report.workingTree.staged.length === 0) lines.push('_None._'); else for (const f of report.workingTree.staged) lines.push(fileLine(f));
  lines.push('');
  lines.push('## Unstaged');
  if (report.workingTree.unstaged.length === 0) lines.push('_None._'); else for (const f of report.workingTree.unstaged) lines.push(fileLine(f));
  lines.push('');
  lines.push('## Untracked');
  if (report.workingTree.untracked.length === 0) lines.push('_None._'); else for (const f of report.workingTree.untracked) lines.push(`- ${pathMd(f)}`);
  lines.push('');
  lines.push('## Findings');
  if (report.findings.length === 0) lines.push('- [info] No findings.'); else for (const f of report.findings) lines.push(findingLine(f));
  lines.push('');
  return `${lines.join('\n')}\n`;
}

function branchesMarkdown(report: Extract<Report, { command: 'branches' }>): string {
  const lines = header(report);
  lines.push(`- Default branch: ${md(report.defaultBranch.name ?? 'unknown')} (${md(report.defaultBranch.source)})`);
  lines.push(`- ${freshnessLine(report)}`);
  lines.push('');
  lines.push(`## Branches (${report.branches.length})`);
  lines.push('| Branch | Upstream | vs base | Age | Notes |');
  lines.push('|---|---|---|---:|---|');
  for (const b of report.branches) {
    const up = b.upstream.state === 'tracking' ? `${md(b.upstream.name ?? '')} ${md(b.upstream.sync?.status ?? '')} +${fmtNum(b.upstream.sync?.ahead)}/-${fmtNum(b.upstream.sync?.behind)}` : md(b.upstream.state);
    const base = b.base?.sync ? `${md(b.base.sync.status)} +${b.base.sync.ahead}/-${b.base.sync.behind}` : 'n/a';
    const notes = [b.isCurrent ? 'current' : '', b.stale ? 'stale' : '', b.mergedIntoDefault ? 'merged' : ''].filter(Boolean).join(', ');
    lines.push(`| ${b.isCurrent ? '*' : ''} ${md(b.name)} | ${up} | ${base} | ${b.ageDays}d | ${notes} |`);
  }
  lines.push('');
  if (report.remoteOnlyBranches && report.remoteOnlyBranches.length > 0) {
    lines.push('## Remote-only branches');
    for (const b of report.remoteOnlyBranches) lines.push(`- ${md(b.name)} (${s(b.oid.slice(0, 12))})`);
    lines.push('');
  }
  lines.push('## Findings');
  if (report.findings.length === 0) lines.push('- [info] No findings.'); else for (const f of report.findings) lines.push(findingLine(f));
  lines.push('');
  return `${lines.join('\n')}\n`;
}

function compareMarkdown(report: Extract<Report, { command: 'compare' }>): string {
  const c = report.comparison;
  const lines = header(report);
  lines.push(`- Base: ${md(c.base.input)} -> ${s(c.base.oid.slice(0, 12))}${c.base.ref ? ` (${md(c.base.ref)})` : ''}`);
  lines.push(`- Head: ${md(c.head.input)} -> ${s(c.head.oid.slice(0, 12))}${c.head.ref ? ` (${md(c.head.ref)})` : ''}`);
  lines.push(`- Status: ${md(c.sync.status)} (ahead ${c.sync.ahead}, behind ${c.sync.behind})`);
  lines.push(`- Merge base: ${s(c.mergeBase?.slice(0, 12) ?? 'none')}`);
  lines.push('');
  lines.push(`## Only in head (${c.headOnlyCommits.total})`);
  if (c.headOnlyCommits.items.length === 0) lines.push('_None._'); else for (const commit of c.headOnlyCommits.items) lines.push(commitLine(commit));
  if (c.headOnlyCommits.truncated) lines.push(`- ... ${c.headOnlyCommits.total - c.headOnlyCommits.items.length} more`);
  lines.push('');
  lines.push(`## Only in base (${c.baseOnlyCommits.total})`);
  if (c.baseOnlyCommits.items.length === 0) lines.push('_None._'); else for (const commit of c.baseOnlyCommits.items) lines.push(commitLine(commit));
  if (c.baseOnlyCommits.truncated) lines.push(`- ... ${c.baseOnlyCommits.total - c.baseOnlyCommits.items.length} more`);
  lines.push('');
  lines.push(`## Files changed (${c.totals.files}, +${c.totals.insertions} -${c.totals.deletions})`);
  if (c.files.length === 0) lines.push('_None._'); else for (const file of c.files) lines.push(fileLine(file));
  lines.push('');
  return `${lines.join('\n')}\n`;
}

function historyMarkdown(report: Extract<Report, { command: 'history' }>): string {
  const lines = header(report);
  lines.push(`- Ref: ${md(report.history.ref ?? '(all local branches)')}`);
  lines.push(`- Showing: ${report.history.commits.length} of ${report.history.total}${report.history.truncated ? ' (truncated)' : ''}`);
  lines.push('');
  lines.push('## Commits');
  if (report.history.commits.length === 0) lines.push('_No commits in range._');
  else for (const c of report.history.commits) lines.push(commitLine(c, true));
  lines.push('');
  return `${lines.join('\n')}\n`;
}

function sessionMarkdown(report: Extract<Report, { command: 'since-last-session' }>): string {
  const lines = header(report);
  lines.push(`- Default branch: ${md(report.defaultBranch.name ?? 'unknown')}`);
  lines.push('');
  lines.push('## Session diff');
  if (report.session.status !== 'compared') {
    lines.push(`- ${md(report.session.status)}`);
    for (const note of report.session.notes ?? []) lines.push(`- ${md(note)}`);
  } else {
    lines.push(`- Baseline: ${s(report.session.baseline?.recordedAt ?? 'unknown')}`);
    const sum = report.session.summary;
    if (sum) {
      lines.push(`- Refs advanced: ${sum.refsAdvanced}`);
      lines.push(`- Refs added: ${sum.refsAdded}`);
      lines.push(`- Refs deleted: ${sum.refsDeleted}`);
      lines.push(`- Refs rewritten: ${sum.refsRewritten}`);
    }
    if (report.session.newlyMerged?.length) lines.push(`- Newly merged: ${report.session.newlyMerged.map(md).join(', ')}`);
  }
  lines.push('');
  lines.push('## Findings');
  if (report.findings.length === 0) lines.push('- [info] No findings.'); else for (const f of report.findings) lines.push(findingLine(f));
  lines.push('');
  return `${lines.join('\n')}\n`;
}

export function formatMarkdown(report: Report): string {
  switch (report.command) {
    case 'scan': return scanMarkdown(report);
    case 'status': return statusMarkdown(report);
    case 'branches': return branchesMarkdown(report);
    case 'compare': return compareMarkdown(report);
    case 'history': return historyMarkdown(report);
    case 'since-last-session': return sessionMarkdown(report);
  }
}

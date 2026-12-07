import process from 'node:process';
import { getStatus, getBranches, openRepository } from '../../core/use-cases.js';
import { formatReport } from '../../formatters/index.js';
import type { Report } from '../../schemas/report.js';

interface HookInput {
  session_id?: string;
  cwd?: string;
  hook_event_name?: string;
  source?: string;
}

async function readStdin(maxBytes = 1024 * 1024): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += buf.length;
    if (total > maxBytes) return '';
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

function emitContext(context: string): void {
  const payload = {
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: context,
    },
  };
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function compactSummary(report: Report): string {
  return formatReport(report, 'claude', { claudeMaxChars: 3500 });
}

export async function runClaudeSessionStartHook(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
  try {
    if (env.REPOSENSE_DISABLE === '1') return;

    const debug = argv.includes('--debug');
    const raw = await readStdin();
    let input: HookInput = {};
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === 'object') input = parsed as HookInput;
      } catch {
        return; // invalid JSON: silent no-op
      }
    }

    if (input.hook_event_name && input.hook_event_name !== 'SessionStart') return;

    const cwd = (typeof input.cwd === 'string' && input.cwd.trim())
      ? input.cwd
      : (env.CLAUDE_PROJECT_DIR?.trim() || process.cwd());

    // Fast path: only emit context inside a git repo; outside repos stay silent.
    const ctx = await openRepository({ cwd, env });
    const status = await getStatus(ctx, { untracked: ctx.config.workingTree.untracked });
    const branches = await getBranches(ctx, { remote: false });

    // Small combined context. Keep it read-only and bounded.
    const parts: string[] = [];
    parts.push(compactSummary(status));
    // Include branches only when there are findings worth attention or branch issues.
    const interesting = branches.findings.length > 0 || branches.branches.some((b) => b.base?.sync && b.base.sync.status !== 'synchronized');
    if (interesting) {
      parts.push(compactSummary(branches));
    }
    const context = parts.join('\n\n').slice(0, 3800);
    if (context.trim()) emitContext(context);

    if (debug) {
      process.stderr.write(`reposense: hook claude-session-start ok (session=${input.session_id ?? 'none'}, source=${input.source ?? 'unknown'})\n`);
    }
  } catch (error) {
    // Hook must never fail the session.
    if (argv.includes('--debug')) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`reposense: hook debug: ${message}\n`);
    }
    return;
  }
}
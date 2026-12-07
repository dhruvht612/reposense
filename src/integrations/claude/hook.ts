// Claude Code SessionStart hook (FR-050, FR-051, FR-055; docs/CLAUDE_INTEGRATION.md §3-5, §9).
// The handler is a function of (stdin, env) -> stdout so it can be tested without a process.
// It never throws, never writes to stderr unless debugging, and the CLI always exits 0.
import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { loadUserConfig, resolveHome } from '../../config/config.js';
import { openRepository, scanRepository } from '../../core/use-cases.js';
import { formatReport } from '../../formatters/index.js';
import { RepoSenseError } from '../../schemas/errors.js';
import { intInRange } from '../../schemas/input.js';
import type { ScanReport } from '../../schemas/report.js';
import { recordScan } from '../../session/record.js';

export const MAX_STDIN_BYTES = 1024 * 1024;

type Source = 'startup' | 'resume' | 'clear' | 'compact';

export interface HookInput {
  sessionId: string | null;
  cwd: string | null;
  source: Source;
}

export interface HookResult {
  /** Exactly what to write to stdout ('' = nothing). */
  stdout: string;
  /** Debug lines for stderr; written only with --debug. */
  debug: string[];
}

// [VERIFY] field names and values against official Claude Code docs (CLAUDE_INTEGRATION.md §10).
export function parseHookInput(raw: string, env: NodeJS.ProcessEnv): HookInput | null {
  if (raw.trim() === '' || Buffer.byteLength(raw) > MAX_STDIN_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const input = parsed as Record<string, unknown>;
  if (input.hook_event_name !== undefined && input.hook_event_name !== 'SessionStart') return null;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v : null);
  const cwdInput = str(input.cwd);
  const projectDir = str(env.CLAUDE_PROJECT_DIR);
  const cwd = cwdInput && path.isAbsolute(cwdInput) ? cwdInput : projectDir && path.isAbsolute(projectDir) ? projectDir : null;
  const sourceRaw = str(input.source);
  const source: Source = sourceRaw === 'resume' || sourceRaw === 'clear' || sourceRaw === 'compact' ? sourceRaw : 'startup';
  // External IDs are opaque, ≤ 200 chars, no control characters (SESSION_TRACKING.md §3.3).
  const id = str(input.session_id);
  const sessionId = id && id.length <= 200 && !/[\u0000-\u001f\u007f]/.test(id) ? id : null;
  return { sessionId, cwd, source };
}

export function hookResponse(context: string): string {
  // [VERIFY] output shape (CLAUDE_INTEGRATION.md §5, V-07).
  return `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } })}\n`;
}

function notice(message: string): string {
  return hookResponse(
    `<reposense-context complete="false">\nRepoSense: ${message}\n</reposense-context>`,
  );
}

const SILENT_CODES = new Set(['E_NOT_A_REPO', 'E_BARE_REPO', 'E_CWD_NOT_FOUND']);
const SAFE_ENV_ID = /^[A-Za-z0-9._#:-]{1,200}$/;

const TRIGGERS = { startup: 'claude-startup', resume: 'claude-resume', clear: 'claude-clear' } as const;

export interface PluginOptions {
  enabled: boolean;
  budgetMs?: number;
  maxChars?: number;
}

// Ranges keep the hook inside the plugin's 10 s hook timeout and Claude Code's 10,000-character
// context limit (CLAUDE_INTEGRATION.md V-04, V-09).
const BUDGET_MS = intInRange(500, 9_000);
const MAX_CHARS = intInRange(500, 10_000);

/**
 * Plugin userConfig (ADR-0008): Claude Code exports each option to hooks as
 * CLAUDE_PLUGIN_OPTION_<KEY>. Values are external input: invalid ones are ignored, never fatal.
 */
export function pluginOptions(env: NodeJS.ProcessEnv, debug: string[] = []): PluginOptions {
  const options: PluginOptions = { enabled: !/^(false|0)$/i.test(env.CLAUDE_PLUGIN_OPTION_ENABLED ?? '') };
  const read = (key: string, schema: typeof BUDGET_MS): number | undefined => {
    const raw = env[key];
    if (raw === undefined || raw === '') return undefined;
    const parsed = schema.safeParse(raw);
    if (parsed.success) return parsed.data;
    debug.push(`ignoring ${key}: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
    return undefined;
  };
  const budgetMs = read('CLAUDE_PLUGIN_OPTION_BUDGET_MS', BUDGET_MS);
  const maxChars = read('CLAUDE_PLUGIN_OPTION_MAX_CHARS', MAX_CHARS);
  if (budgetMs !== undefined) options.budgetMs = budgetMs;
  if (maxChars !== undefined) options.maxChars = maxChars;
  return options;
}

async function analyze(input: HookInput & { cwd: string }, env: NodeJS.ProcessEnv, plugin: PluginOptions, debug: string[]): Promise<string> {
  const user = await loadUserConfig({ home: resolveHome(env), env });
  const ctx = await openRepository({
    cwd: input.cwd,
    env,
    overrides: {
      git: { commandTimeoutMs: user.hook.commandTimeoutMs },
      ...(plugin.maxChars !== undefined ? { claude: { maxChars: plugin.maxChars } } : {}),
    },
  });
  let report: ScanReport = await scanRepository(ctx);

  // Compaction is not new repository activity: re-emit context without recording (§3.1).
  const record = input.source !== 'compact' && ctx.config.scan.record && env.REPOSENSE_NO_RECORD !== '1';
  if (record) {
    // A cleared conversation is a new RepoSense session even if Claude keeps the session_id
    // ([VERIFY] V-11), so it gets a distinct external id.
    const externalId = input.sessionId
      ? input.source === 'clear'
        ? `${input.sessionId}#clear-${report.generatedAt}`
        : input.sessionId
      : null;
    let defaultComparisonOid: string | null = null;
    const cmpRef = report.defaultBranch.comparisonRef;
    if (cmpRef) {
      const res = await ctx.repo.git.run(ctx.repo.root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${cmpRef}^{commit}`]);
      defaultComparisonOid = res.exitCode === 0 ? res.stdout.toString('utf8').trim() || null : null;
    }
    const trigger = TRIGGERS[input.source as Exclude<Source, 'compact'>];
    const recorded = await recordScan({
      report,
      config: ctx.config,
      home: ctx.home,
      trigger,
      sessionSource: 'claude',
      externalSessionId: externalId,
      defaultComparisonOid,
      onWarn: (m) => debug.push(`storage: ${m}`),
    });
    report = { ...report, ...(recorded.scanId ? { scanId: recorded.scanId } : {}), session: recorded.session };
    await exportSessionId(externalId, env, debug);
  }
  return hookResponse(formatReport(report, 'claude', { claudeMaxChars: ctx.config.claude.maxChars }));
}

/**
 * Links later CLI calls in the same Claude session (SESSION_TRACKING.md §3.2). Claude Code is
 * believed to provide CLAUDE_ENV_FILE to SessionStart hooks [VERIFY V-10]; without it, nothing
 * is written. Only IDs from a safe character set are exported, so the line cannot inject shell.
 */
async function exportSessionId(id: string | null, env: NodeJS.ProcessEnv, debug: string[]): Promise<void> {
  const file = env.CLAUDE_ENV_FILE;
  if (!id || !file || !path.isAbsolute(file) || !SAFE_ENV_ID.test(id)) return;
  try {
    await appendFile(file, `export REPOSENSE_SESSION_ID=${id}\n`, 'utf8');
  } catch (error) {
    debug.push(`could not write CLAUDE_ENV_FILE: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function handleSessionStart(raw: string, env: NodeJS.ProcessEnv = process.env): Promise<HookResult> {
  const debug: string[] = [];
  if (env.REPOSENSE_DISABLE === '1') return { stdout: '', debug: ['disabled by REPOSENSE_DISABLE=1'] };
  const plugin = pluginOptions(env, debug);
  if (!plugin.enabled) return { stdout: '', debug: [...debug, 'disabled by the plugin option "enabled"'] };
  const parsed = parseHookInput(raw, env);
  if (!parsed) return { stdout: '', debug: ['invalid or non-SessionStart input; no output'] };
  const input = { ...parsed, cwd: parsed.cwd ?? process.cwd() };

  let budgetMs = plugin.budgetMs ?? 5000;
  if (plugin.budgetMs === undefined) {
    try {
      budgetMs = (await loadUserConfig({ home: resolveHome(env), env })).hook.budgetMs;
    } catch {
      // invalid config: keep the default budget; analyze() will surface the config error
    }
  }
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<string>((resolve) => {
    timer = setTimeout(
      () => resolve(notice(`analysis did not finish within ${budgetMs} ms; run "reposense scan" for the full report.`)),
      budgetMs,
    );
  });
  try {
    // ponytail: on budget expiry in-flight Git commands are abandoned, not killed; each is still
    // bounded by hook.commandTimeoutMs. Thread an AbortSignal through GitRunner if that matters.
    const stdout = await Promise.race([analyze(input, env, plugin, debug), timeout]);
    return { stdout, debug };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    debug.push(message);
    if (error instanceof RepoSenseError) {
      if (SILENT_CODES.has(error.code)) return { stdout: '', debug };
      if (error.code === 'E_GIT_NOT_FOUND' || error.code === 'E_GIT_UNSUPPORTED') {
        return { stdout: notice(`Git not available (${error.message}).`), debug };
      }
    }
    return { stdout: notice('could not analyze this repository; run "reposense scan --debug" for details.'), debug };
  } finally {
    clearTimeout(timer);
  }
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += buf.length;
    if (total > MAX_STDIN_BYTES) return '';
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** CLI entry: read stdin, write the response, never throw. */
export async function runClaudeSessionStartHook(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const debugEnabled = argv.includes('--debug') || env.REPOSENSE_LOG_LEVEL === 'debug';
  try {
    const result = await handleSessionStart(await readStdin(), env);
    if (result.stdout) process.stdout.write(result.stdout);
    if (debugEnabled) for (const line of result.debug) process.stderr.write(`reposense: hook debug: ${line}\n`);
  } catch (error) {
    if (debugEnabled) process.stderr.write(`reposense: hook debug: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

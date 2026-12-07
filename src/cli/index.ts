import { Command, CommanderError, InvalidArgumentError } from 'commander';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { createLogger } from './logger.js';
import { formatReport } from '../formatters/index.js';
import {
  openRepository,
  scanRepository,
  getStatus,
  getBranches,
  compareRefs,
  getHistory,
  TOOL_VERSION,
} from '../core/use-cases.js';
import { RepoSenseError } from '../schemas/errors.js';
import { SCHEMA_VERSION } from '../schemas/report.js';
import type { ScanReport, SessionReport } from '../schemas/report.js';
import { FormatSchema, BranchSortSchema, WhenSchema, intInRange, RefInputSchema } from '../schemas/input.js';
import type { Format } from '../schemas/input.js';
import type { UserConfig } from '../schemas/config.js';
import { recordScan } from '../session/record.js';
import { startDashboard } from '../dashboard/index.js';

interface GlobalOpts {
  cwd?: string;
  format?: string;
  json?: boolean;
  color?: boolean;
  config?: string;
  verbose?: boolean;
  debug?: boolean;
  timeout?: string;
}

function parseFormat(value: string): Format {
  const parsed = FormatSchema.safeParse(value);
  if (!parsed.success) throw new InvalidArgumentError(`invalid format '${value}': expected terminal|json|markdown|claude`);
  return parsed.data;
}

function parseIntOpt(name: string, min: number, max: number) {
  return (value: string): number => {
    const parsed = intInRange(min, max).safeParse(value);
    if (!parsed.success) throw new InvalidArgumentError(`${name}: ${parsed.error.issues[0]?.message ?? 'invalid number'}`);
    return parsed.data;
  };
}

function parseWhenOpt(value: string): Date {
  const parsed = WhenSchema.safeParse(value);
  if (!parsed.success) throw new InvalidArgumentError(parsed.error.issues[0]?.message ?? `invalid time '${value}'`);
  return parsed.data;
}

function parseRefArg(value: string): string {
  const parsed = RefInputSchema.safeParse(value);
  if (!parsed.success) throw new InvalidArgumentError(`invalid ref '${value}': ${parsed.error.issues[0]?.message ?? 'invalid'}`);
  return parsed.data;
}

function resolveFormat(opts: GlobalOpts): Format {
  if (opts.json) return 'json';
  if (opts.format) return parseFormat(opts.format);
  return 'terminal';
}

function getGlobals(cmd: Command): GlobalOpts {
  return cmd.optsWithGlobals() as GlobalOpts;
}

function makeOverrides(opts: GlobalOpts): UserConfig {
  const overrides: UserConfig = {};
  if (opts.timeout) {
    const n = parseIntOpt('--timeout', 100, 600000)(opts.timeout);
    overrides.git = { commandTimeoutMs: n };
  }
  return overrides;
}

function fatalJson(code: string, message: string, hint?: string): string {
  return `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, error: { code, message, ...(hint ? { hint } : {}) } })}\n`;
}

async function runAction(cmd: Command, fn: () => Promise<void>): Promise<void> {
  const opts = getGlobals(cmd);
  const format = resolveFormat(opts);
  const logger = createLogger({ debug: Boolean(opts.debug), verbose: Boolean(opts.verbose) });
  try {
    await fn();
  } catch (error) {
    handleError(error, format, logger, opts.debug === true);
  }
}

function handleError(error: unknown, format: Format, _logger: ReturnType<typeof createLogger>, debug: boolean): never {
  if (error instanceof CommanderError) {
    // --help / --version: Commander has already printed the output; exit quietly.
    if (error.exitCode === 0) process.exit(0);
    const message = error.message.replace(/^error: /, '');
    if (format === 'json') process.stdout.write(fatalJson('E_USAGE', message));
    else process.stderr.write(`reposense: error: ${message}\n`);
    process.exit(2);
  }
  if (error instanceof RepoSenseError) {
    if (format === 'json') {
      process.stdout.write(fatalJson(error.code, error.message, error.hint));
    } else {
      process.stderr.write(`reposense: error: ${error.message}\n`);
      if (error.hint) process.stderr.write(`  hint: ${error.hint}\n`);
      if (debug && error.cause instanceof Error && error.cause.stack) process.stderr.write(`${error.cause.stack}\n`);
    }
    process.exit(error.exitCode);
  }
  const message = error instanceof Error ? error.message : String(error);
  if (format === 'json') {
    process.stdout.write(fatalJson('E_INTERNAL', message));
  } else {
    process.stderr.write(`reposense: error: ${message}\n`);
    if (debug && error instanceof Error && error.stack) process.stderr.write(`${error.stack}\n`);
  }
  process.exit(1);
}

async function withRepo<T>(cmd: Command, fn: (ctx: Awaited<ReturnType<typeof openRepository>>, opts: GlobalOpts) => Promise<T>): Promise<T> {
  const opts = getGlobals(cmd);
  const overrides = makeOverrides(opts);
  const ctx = await openRepository({
    cwd: opts.cwd ?? process.cwd(),
    env: process.env,
    configPath: opts.config,
    overrides,
  });
  return fn(ctx, opts);
}

function writeReport(format: Format, report: unknown, claudeMaxChars: number | undefined): void {
  const r = report as import('../schemas/report.js').Report;
  process.stdout.write(formatReport(r, format, claudeMaxChars === undefined ? {} : { claudeMaxChars }));
}

async function maybeRecord(report: ScanReport, ctx: Awaited<ReturnType<typeof openRepository>>, trigger: 'cli-scan' | 'cli-since-last-session' | 'dashboard-scan', explicitNoRecord: boolean): Promise<ScanReport> {
  const disabled = explicitNoRecord || !ctx.config.scan.record || process.env.REPOSENSE_NO_RECORD === '1';
  if (disabled) return report;
  try {
    let defaultComparisonOid: string | null = null;
    const cmpRef = report.defaultBranch.comparisonRef;
    if (cmpRef) {
      const res = await ctx.repo.git.run(ctx.repo.root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${cmpRef}^{commit}`]);
      defaultComparisonOid = res.exitCode === 0 ? res.stdout.toString('utf8').trim() || null : null;
    }
    const recorded = await recordScan({
      report,
      config: ctx.config,
      home: ctx.home,
      trigger,
      sessionSource: process.env.REPOSENSE_SESSION_ID ? 'env' : 'cli',
      externalSessionId: process.env.REPOSENSE_SESSION_ID ?? null,
      defaultComparisonOid,
      onWarn: (m) => { process.stderr.write(`reposense: warn: ${m}\n`); },
    });
    return { ...report, ...(recorded.scanId ? { scanId: recorded.scanId } : {}), session: recorded.session };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`reposense: warn: session storage unavailable: ${message}\n`);
    return { ...report, session: { status: 'unavailable', notes: [message] } };
  }
}

export function createProgram(): Command {
  const program = new Command();
  program
    .name('reposense')
    .description('Local-first, read-only Git intelligence CLI.')
    .version(TOOL_VERSION, '-V, --version', 'Print version.')
    .showHelpAfterError(false)
    .configureOutput({
      writeOut: (str) => { process.stdout.write(str); },
      writeErr: (str) => { process.stderr.write(str); },
      // handleError prints usage errors once, in the requested format.
      outputError: () => {},
    })
    .exitOverride()
    .option('-C, --cwd <path>', 'Analyze the repository containing <path>.')
    .option('-f, --format <format>', 'Output format: terminal|json|markdown|claude')
    .option('--json', 'Same as --format json')
    .option('--no-color', 'Disable colors (reserved; terminal output has no color).')
    .option('--config <path>', 'Extra config file layered over user config.')
    .option('-v, --verbose', 'Informational logs on stderr.')
    .option('--debug', 'Debug logs and stack traces on stderr.')
    .option('--timeout <ms>', 'Timeout for each Git command in milliseconds.');

  program
    .command('scan')
    .description('Full repository report.')
    .option('--no-record', 'Do not record this scan.')
    .option('--max-branches <n>', 'Branch analysis cap (1-1000).', parseIntOpt('--max-branches', 1, 1000))
    .option('--recent <n>', 'Recent commits to include (0-200).', parseIntOpt('--recent', 0, 200))
    .option('--stale-days <n>', 'Staleness threshold (1-3650).', parseIntOpt('--stale-days', 1, 3650))
    .option('--no-untracked', 'Skip untracked-file enumeration.')
    .action(async function (this: Command) {
      await runAction(this, async () => {
        const opts = getGlobals(this);
        const format = resolveFormat(opts);
              const local = this.opts() as { record?: boolean; maxBranches?: number; recent?: number; staleDays?: number; untracked?: boolean };
        const { report, claudeMaxChars } = await withRepo(this, async (ctx) => {
          ctx.config.branches.maxBranches = local.maxBranches ?? ctx.config.branches.maxBranches;
          ctx.config.branches.staleDays = local.staleDays ?? ctx.config.branches.staleDays;
          ctx.config.scan.recentCommits = local.recent ?? ctx.config.scan.recentCommits;
          if (local.untracked === false) ctx.config.workingTree.untracked = 'no';
          const base = await scanRepository(ctx, { untracked: ctx.config.workingTree.untracked });
          const report = await maybeRecord(base, ctx, 'cli-scan', local.record === false);
          return { report, claudeMaxChars: ctx.config.claude.maxChars };
        });
        writeReport(format, report, claudeMaxChars);
      });
    });

  program
    .command('status')
    .description('Working tree, HEAD and in-progress operations.')
    .option('--no-untracked', 'Skip untracked files.')
    .option('--max-files <n>', 'Maximum files listed per category (1-5000).', parseIntOpt('--max-files', 1, 5000))
    .action(async function (this: Command) {
      await runAction(this, async () => {
        const opts = getGlobals(this);
        const format = resolveFormat(opts);
              const local = this.opts() as { untracked?: boolean; maxFiles?: number };
        const { report, claudeMaxChars } = await withRepo(this, async (ctx) => {
          if (local.untracked === false) ctx.config.workingTree.untracked = 'no';
          if (local.maxFiles !== undefined) ctx.config.workingTree.maxFiles = local.maxFiles;
          const report = await getStatus(ctx, { untracked: ctx.config.workingTree.untracked });
          return { report, claudeMaxChars: ctx.config.claude.maxChars };
        });
        writeReport(format, report, claudeMaxChars);
      });
    });

  program
    .command('branches')
    .description('Branch synchronization overview.')
    .option('--max-branches <n>', 'Cap on analyzed branches.', parseIntOpt('--max-branches', 1, 1000))
    .option('--stale-days <n>', 'Staleness threshold.', parseIntOpt('--stale-days', 1, 3650))
    .option('--remote', 'Also list remote-tracking branches with no local counterpart.')
    .option('--sort <key>', 'Sort: recent|name|behind', (v: string) => {
      const p = BranchSortSchema.safeParse(v);
      if (!p.success) throw new InvalidArgumentError(`invalid sort '${v}': expected recent|name|behind`);
      return p.data;
    })
    .action(async function (this: Command) {
      await runAction(this, async () => {
        const opts = getGlobals(this);
        const format = resolveFormat(opts);
              const local = this.opts() as { maxBranches?: number; staleDays?: number; remote?: boolean; sort?: 'recent' | 'name' | 'behind' };
        const { report, claudeMaxChars } = await withRepo(this, async (ctx) => {
          if (local.maxBranches !== undefined) ctx.config.branches.maxBranches = local.maxBranches;
          if (local.staleDays !== undefined) ctx.config.branches.staleDays = local.staleDays;
          const report = await getBranches(ctx, { remote: Boolean(local.remote), ...(local.sort ? { sort: local.sort } : {}) });
          return { report, claudeMaxChars: ctx.config.claude.maxChars };
        });
        writeReport(format, report, claudeMaxChars);
      });
    });

  program
    .command('compare')
    .description('Compare two refs (default head is HEAD).')
    .argument('<base>', 'Base ref', parseRefArg)
    .argument('[head]', 'Head ref (defaults to HEAD)', parseRefArg)
    .option('--max-commits <n>', 'Commits listed per side (0-1000).', parseIntOpt('--max-commits', 0, 1000))
    .option('--no-files', 'Omit changed-file list.')
    .action(async function (this: Command, base: string, head?: string) {
      await runAction(this, async () => {
        const opts = getGlobals(this);
        const format = resolveFormat(opts);
              const local = this.opts() as { maxCommits?: number; files?: boolean };
        const { report, claudeMaxChars } = await withRepo(this, async (ctx) => {
          const report = await compareRefs(ctx, base, head ?? 'HEAD', { maxCommits: local.maxCommits ?? 50, files: local.files !== false });
          return { report, claudeMaxChars: ctx.config.claude.maxChars };
        });
        writeReport(format, report, claudeMaxChars);
      });
    });

  program
    .command('history')
    .description('Recent commits.')
    .option('--since <when>', 'Duration (30m/12h/7d/2w) or ISO date/datetime', parseWhenOpt)
    .option('--until <when>', 'Duration or ISO date/datetime', parseWhenOpt)
    .option('--ref <ref>', 'Ref to walk (mutually exclusive with --all)', parseRefArg)
    .option('--all', 'All local branches (deduplicated).')
    .option('--max-count <n>', 'Maximum commits (1-5000).', parseIntOpt('--max-count', 1, 5000))
    .option('--stat', 'Include per-commit file statistics.')
    .action(async function (this: Command) {
      await runAction(this, async () => {
        const opts = getGlobals(this);
        const format = resolveFormat(opts);
              const local = this.opts() as { since?: Date; until?: Date; ref?: string; all?: boolean; maxCount?: number; stat?: boolean };
        if (local.ref && local.all) {
          throw new RepoSenseError('E_USAGE', '--ref and --all are mutually exclusive');
        }
        const { report, claudeMaxChars } = await withRepo(this, async (ctx) => {
          const report = await getHistory(ctx, {
            since: local.since ?? null,
            until: local.until ?? null,
            ref: local.ref ?? 'HEAD',
            all: Boolean(local.all),
            maxCount: local.maxCount ?? ctx.config.history.maxCount,
            stat: Boolean(local.stat),
          });
          return { report, claudeMaxChars: ctx.config.claude.maxChars };
        });
        writeReport(format, report, claudeMaxChars);
      });
    });

  program
    .command('since-last-session')
    .description('Compare the current repository state to the previous recorded session.')
    .option('--session <id>', 'Use a specific session baseline.')
    .option('--scan <id>', 'Use a specific scan baseline.')
    .option('--record', 'Record the current state as a scan after comparing.')
    .option('--max-branches <n>', 'Branch analysis cap (1-1000).', parseIntOpt('--max-branches', 1, 1000))
    .action(async function (this: Command) {
      await runAction(this, async () => {
        const opts = getGlobals(this);
        const format = resolveFormat(opts);
              const local = this.opts() as { session?: string; scan?: string; record?: boolean; maxBranches?: number };
        if (local.session && local.scan) throw new RepoSenseError('E_USAGE', '--session and --scan are mutually exclusive');
        const { report, claudeMaxChars } = await withRepo(this, async (ctx) => {
          if (local.maxBranches !== undefined) ctx.config.branches.maxBranches = local.maxBranches;
          const base = await scanRepository(ctx);
          const persisted = local.record === true && ctx.config.scan.record && process.env.REPOSENSE_NO_RECORD !== '1';
          let session: SessionReport['session'];
          let scanId: string | undefined;
          try {
            let defaultComparisonOid: string | null = null;
            const cmpRef = base.defaultBranch.comparisonRef;
            if (cmpRef) {
              const res = await ctx.repo.git.run(ctx.repo.root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${cmpRef}^{commit}`]);
              defaultComparisonOid = res.exitCode === 0 ? res.stdout.toString('utf8').trim() || null : null;
            }
            const result = await recordScan({
              report: base,
              config: ctx.config,
              home: ctx.home,
              trigger: 'cli-since-last-session',
              sessionSource: process.env.REPOSENSE_SESSION_ID ? 'env' : 'cli',
              externalSessionId: process.env.REPOSENSE_SESSION_ID ?? null,
              defaultComparisonOid,
              persist: persisted,
              baselineScanId: local.scan ?? null,
              baselineSessionId: local.session ?? null,
              onWarn: (m) => { process.stderr.write(`reposense: warn: ${m}\n`); },
            });
            session = result.session;
            scanId = result.scanId;
          } catch (error) {
            if (error instanceof RepoSenseError && (error.code === 'E_INVALID_INPUT' || error.code === 'E_STORAGE_UNAVAILABLE')) throw error;
            const message = error instanceof Error ? error.message : String(error);
            session = { status: 'unavailable', notes: [message] };
          }
          const { session: _baseSession, scanId: _baseScanId, ...rest } = base;
          void _baseSession;
          void _baseScanId;
          const out: SessionReport = {
            ...rest,
            command: 'since-last-session',
            ...(scanId ? { scanId } : {}),
            session,
            findings: base.findings,
          };
          return { report: out, claudeMaxChars: ctx.config.claude.maxChars };
        });
        writeReport(format, report, claudeMaxChars);
      });
    });

  program
    .command('dashboard')
    .description('Start local web dashboard (loopback only).')
    .argument('[paths...]', 'Repository paths to serve (default: cwd)')
    .option('--port <n>', 'Port on 127.0.0.1 (0 = free port).', parseIntOpt('--port', 0, 65535))
    .option('--no-record', 'Do not record dashboard scans.')
    .action(async function (this: Command, paths: string[]) {
      await runAction(this, async () => {
        const opts = getGlobals(this);
              const local = this.opts() as { port?: number; record?: boolean };
        const cwdPaths = paths.length > 0 ? paths : [opts.cwd ?? process.cwd()];
        const dash = await startDashboard({ cwdPaths, port: local.port ?? 4317, record: local.record !== false, env: process.env });
        process.stdout.write(`RepoSense dashboard: ${dash.url}\n`);
        process.stderr.write('Press Ctrl+C to stop.\n');
        await new Promise<void>((resolve) => {
          const done = () => { void dash.close().finally(resolve); };
          process.once('SIGINT', done);
          process.once('SIGTERM', done);
        });
      });
    });

  // Claude Code integration installer (FR-053, FR-054; docs/CLAUDE_INTEGRATION.md §7-8).
  const integrationArg = (value: string) => {
    if (value !== 'claude') throw new InvalidArgumentError('only "claude" is supported');
    return value;
  };
  const scopeOpt = (value: string) => {
    if (value !== 'user' && value !== 'project') throw new InvalidArgumentError('expected "user" or "project"');
    return value;
  };
  const runIntegration = async (cmd: Command, mode: 'install' | 'uninstall') => {
    await runAction(cmd, async () => {
      const local = cmd.opts() as { scope?: 'user' | 'project'; hook?: boolean; skill?: boolean; dryRun?: boolean; yes?: boolean };
      const scope = local.scope ?? 'user';
      const dryRun = local.dryRun === true;
      if (!dryRun && !local.yes && !process.stdin.isTTY) {
        throw new RepoSenseError('E_USAGE', `${mode} requires --yes when stdin is not a terminal`, { hint: 'add --yes, or use --dry-run to preview' });
      }
      const inst = await import('../integrations/claude/install.js');
      const { resolveHome } = await import('../config/config.js');
      const projectRoot = scope === 'project' ? await withRepo(cmd, async (ctx) => ctx.repo.root) : undefined;
      const targets = inst.resolveTargets(scope, { home: resolveHome(process.env), ...(projectRoot ? { projectRoot } : {}) });
      const plan =
        mode === 'install'
          ? await inst.planInstall({ targets, hook: local.hook !== false, skill: local.skill !== false, command: await inst.resolveHookCommand(process.env) })
          : await inst.planUninstall({ targets });
      if (mode === 'uninstall' && plan.noop) {
        process.stdout.write(`RepoSense is not installed for Claude Code (scope: ${scope}).\n`);
        return;
      }
      process.stdout.write(inst.renderPlan(plan, mode === 'install' ? 'Install plan' : 'Uninstall plan', dryRun));
      if (dryRun) return;
      if (plan.noop) {
        await plan.apply(); // re-verifies; writes the manifest only if it is missing
        process.stdout.write('Nothing to change.\n');
        return;
      }
      if (!local.yes) {
        const { createInterface } = await import('node:readline/promises');
        const rl = createInterface({ input: process.stdin, output: process.stderr });
        const answer = await rl.question('Proceed? [y/N] ');
        rl.close();
        if (!/^y(es)?$/i.test(answer.trim())) {
          process.stdout.write('Cancelled; no files written.\n');
          return;
        }
      }
      try {
        await plan.apply();
      } catch (error) {
        if (error instanceof RepoSenseError) throw error;
        throw new RepoSenseError('E_INSTALL_FAILED', `${mode} failed: ${(error as Error).message}`, { cause: error });
      }
      process.stdout.write(mode === 'install' ? 'Installed. New Claude Code sessions will receive RepoSense context.\n' : 'Uninstalled.\n');
    });
  };
  program
    .command('install')
    .description('Install an integration (claude: SessionStart hook and /reposense skill).')
    .argument('<integration>', 'Integration to install: claude', integrationArg)
    .option('--scope <scope>', 'user (~/.claude) or project (<repo>/.claude).', scopeOpt, 'user')
    .option('--no-hook', 'Install only the skill.')
    .option('--no-skill', 'Install only the hook.')
    .option('--dry-run', 'Print the plan; write nothing.')
    .option('-y, --yes', 'Do not ask for confirmation.')
    .action(async function (this: Command) {
      await runIntegration(this, 'install');
    });
  program
    .command('uninstall')
    .description('Remove an integration installed by RepoSense.')
    .argument('<integration>', 'Integration to remove: claude', integrationArg)
    .option('--scope <scope>', 'user or project.', scopeOpt, 'user')
    .option('--dry-run', 'Print the plan; write nothing.')
    .option('-y, --yes', 'Do not ask for confirmation.')
    .action(async function (this: Command) {
      await runIntegration(this, 'uninstall');
    });

  // Internal hook command. Must always exit 0 (FR-055 / hook safety).
  const hook = program.command('hook').description('Internal hook entry points.');
  hook
    .command('claude-session-start')
    .description('Internal: Claude Code SessionStart hook.')
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .option('--debug', 'Debug logs to stderr.')
    .action(async function (this: Command) {
      const { runClaudeSessionStartHook } = await import('../integrations/claude/hook.js');
      const opts = this.opts() as { debug?: boolean };
      await runClaudeSessionStartHook(opts.debug ? ['--debug'] : [], process.env);
      process.exit(0);
    });

  return program;
}



export async function main(argv = process.argv): Promise<void> {
  const program = createProgram();
  try {
    await program.parseAsync(argv);
  } catch (error) {
    const opts = program.optsWithGlobals?.() as GlobalOpts | undefined;
    const format = opts ? resolveFormat(opts) : 'terminal';
    handleError(error, format, createLogger({ debug: Boolean(opts?.debug), verbose: Boolean(opts?.verbose) }), Boolean(opts?.debug));
  }
}

// Direct execution: dist/cli/index.js (npm, possibly via a bin symlink) or the plugin bundle.
function isMain(): boolean {
  try {
    return process.argv[1] != null && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
if (isMain()) {
  void main();
}





import { Command, CommanderError, InvalidArgumentError } from 'commander';
import { readFileSync } from 'node:fs';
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
import { FormatSchema, BranchSortSchema, WhenSchema, intInRange, RefInputSchema } from '../schemas/input.js';
import type { Format } from '../schemas/input.js';
import type { UserConfig } from '../schemas/config.js';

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

function readVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version?: string };
    return pkg.version ?? TOOL_VERSION;
  } catch {
    return TOOL_VERSION;
  }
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
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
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
    const code = error.exitCode === 0 ? 0 : 2;
    if (format === 'json' && code !== 0) process.stdout.write(fatalJson('E_USAGE', error.message));
    else process.stderr.write(`reposense: error: ${error.message}\n`);
    process.exit(code);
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
  // report is typed by callers; runtime shape is validated by use-case schemas.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  const r = report as import('../schemas/report.js').Report;
  process.stdout.write(formatReport(r, format, claudeMaxChars === undefined ? {} : { claudeMaxChars }));
}

export function createProgram(): Command {
  const program = new Command();
  program
    .name('reposense')
    .description('Local-first, read-only Git intelligence CLI.')
    .version(readVersion(), '-V, --version', 'Print version.')
    .showHelpAfterError(false)
    .configureOutput({
      writeOut: (str) => { process.stdout.write(str); },
      writeErr: (str) => { process.stderr.write(str); },
      outputError: (str, write) => { write(str); },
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
    .option('--no-record', 'Do not record this scan (storage not implemented yet).')
    .option('--max-branches <n>', 'Branch analysis cap (1-1000).', parseIntOpt('--max-branches', 1, 1000))
    .option('--recent <n>', 'Recent commits to include (0-200).', parseIntOpt('--recent', 0, 200))
    .option('--stale-days <n>', 'Staleness threshold (1-3650).', parseIntOpt('--stale-days', 1, 3650))
    .option('--no-untracked', 'Skip untracked-file enumeration.')
    .action(async function (this: Command) {
      await runAction(this, async () => {
        const opts = getGlobals(this);
        const format = resolveFormat(opts);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
        const local = this.opts() as { record?: boolean; maxBranches?: number; recent?: number; staleDays?: number; untracked?: boolean };
        if (local.record === false) {
          process.env.REPOSENSE_NO_RECORD = process.env.REPOSENSE_NO_RECORD ?? '1';
        }
        const { report, claudeMaxChars } = await withRepo(this, async (ctx) => {
          ctx.config.branches.maxBranches = local.maxBranches ?? ctx.config.branches.maxBranches;
          ctx.config.branches.staleDays = local.staleDays ?? ctx.config.branches.staleDays;
          ctx.config.scan.recentCommits = local.recent ?? ctx.config.scan.recentCommits;
          if (local.untracked === false) ctx.config.workingTree.untracked = 'no';
          const report = await scanRepository(ctx, { untracked: ctx.config.workingTree.untracked });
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
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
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
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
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
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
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
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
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
    .description('Changes since the previous session (requires session storage).')
    .option('--session <id>', 'Use a specific session baseline (not implemented).')
    .option('--scan <id>', 'Use a specific scan baseline (not implemented).')
    .option('--record', 'Record current state (not implemented).')
    .action(async function (this: Command) {
      await runAction(this, async () => {
        throw new RepoSenseError(
          'E_STORAGE_UNAVAILABLE',
          'session storage is not available in this build',
          { hint: 'run `reposense scan` for a full report; session tracking will be available when storage is implemented' },
        );
      });
    });

  // Internal hook command placeholder: always exits 0 (FR-055). Full behavior in later phase.
  const hook = program.command('hook').description('Internal hook entry points.');
  hook
    .command('claude-session-start')
    .description('Internal: Claude Code SessionStart hook.')
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .action(async () => {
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

// Direct execution
const isMain = process.argv[1] != null && /cli[/\\]index\.(js|ts)$/.test(process.argv[1]);
if (isMain) {
  void main();
}

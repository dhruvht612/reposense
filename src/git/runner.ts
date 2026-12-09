// The only module that spawns processes (ARCHITECTURE.md §6, SECURITY.md §2-6).
// Every invocation is checked against a read-only allowlist BEFORE spawning (SEC-001, SEC-003),
// runs without a shell (SEC-002), with hardening options that neutralize repository-configured
// programs (SEC-005), and with a sanitized environment (SEC-012).
import { execa } from 'execa';
import { constants as fsConstants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import path from 'node:path';
import { RepoSenseError } from '../schemas/errors.js';

export const HARDENING_ARGS = [
  '--no-optional-locks',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.pager=cat',
  '-c', 'color.ui=false',
  '-c', 'core.quotepath=false',
  '-c', 'log.showSignature=false',
  '-c', 'diff.external=',
] as const;

const MIN_VERSION = [2, 30, 0] as const;

interface Rule {
  /** Allowed flags. A flag "--x=" allows "--x=<value>"; "--x" allows exactly "--x". */
  flags: readonly string[];
  /** Maximum positional arguments (refs, ranges, paths). */
  maxPositional: number;
  /** Extra structural check. */
  check?: (flags: string[], positional: string[]) => boolean;
}

const NO_EXT = ['--no-ext-diff', '--no-textconv'];

// TECHNICAL_SPEC.md §7.3. Anything not listed here throws E_GIT_FORBIDDEN before spawning.
export const ALLOWLIST: Readonly<Record<string, Rule>> = {
  version: { flags: [], maxPositional: 0 },
  'rev-parse': {
    flags: [
      '--show-toplevel', '--git-dir', '--git-common-dir', '--is-bare-repository',
      '--is-inside-work-tree', '--is-shallow-repository', '--abbrev-ref', '--symbolic-full-name',
      '--verify', '--quiet', '--git-path',
    ],
    maxPositional: 2,
  },
  status: {
    flags: ['--porcelain=v2', '-z', '--branch', '--untracked-files=normal', '--untracked-files=no', '--ignore-submodules=dirty'],
    maxPositional: 0,
  },
  diff: {
    flags: ['--numstat', '--name-status', '--shortstat', '-z', '--cached', '--find-renames', ...NO_EXT],
    maxPositional: 2,
    check: (flags) => flags.includes('--no-ext-diff') && flags.includes('--no-textconv') &&
      (flags.includes('--numstat') || flags.includes('--name-status') || flags.includes('--shortstat')),
  },
  'for-each-ref': {
    flags: ['--format=', '--merged=', '--no-merged=', '--sort=', '--count=', '--contains='],
    maxPositional: 1000,
  },
  'rev-list': {
    flags: ['--count', '--left-right', '--max-count=', '--since=', '--until='],
    maxPositional: 1000,
  },
  log: {
    flags: ['-z', '--format=', '--max-count=', '--since=', '--until=', '--numstat', '--no-merges',
      '--first-parent', '--source', '--find-renames', ...NO_EXT],
    maxPositional: 1000,
    check: (flags) => flags.includes('--no-ext-diff') && flags.includes('--no-textconv') &&
      flags.some((f) => f.startsWith('--max-count=')) && !flags.some((f) => /%G/.test(f)),
  },
  show: {
    flags: ['--no-patch', '--numstat', '--name-status', '--format=', '-z', '--find-renames', ...NO_EXT],
    maxPositional: 1,
    check: (flags) => flags.includes('--no-ext-diff') && flags.includes('--no-textconv') &&
      (flags.includes('--no-patch') || flags.includes('--numstat') || flags.includes('--name-status')) &&
      !flags.some((f) => /%G/.test(f)),
  },
  'merge-base': {
    flags: ['--is-ancestor'],
    maxPositional: 2,
    check: (_flags, pos) => pos.length === 2,
  },
  'cat-file': { flags: ['-e', '-t'], maxPositional: 1, check: (flags, pos) => flags.length === 1 && pos.length === 1 },
  worktree: {
    flags: ['--porcelain', '-z'],
    maxPositional: 1,
    check: (flags, pos) => pos.length === 1 && pos[0] === 'list' && flags.includes('--porcelain'),
  },
  remote: { flags: [], maxPositional: 0 },
  config: {
    flags: ['--get', '--get-regexp', '--get-urlmatch', '--null', '--local', '--global'],
    maxPositional: 2,
    check: (flags) => flags.some((f) => f === '--get' || f === '--get-regexp' || f === '--get-urlmatch'),
  },
  'symbolic-ref': {
    flags: ['--quiet', '--short'],
    maxPositional: 1,
    // Two arguments would WRITE a symbolic ref; exactly one reads it.
    check: (_flags, pos) => pos.length === 1,
  },
  'check-ref-format': { flags: ['--branch', '--allow-onelevel'], maxPositional: 1 },
};

/** Throws E_GIT_FORBIDDEN unless `args` is an allowlisted read-only invocation (SEC-003). */
export function assertAllowed(args: readonly string[]): void {
  const [sub, ...rest] = args;
  const rule = sub === undefined ? undefined : ALLOWLIST[sub];
  const forbid = (why: string): never => {
    throw new RepoSenseError('E_GIT_FORBIDDEN', `forbidden git invocation (${why}): git ${args.join(' ')}`, { hint: 'this is a RepoSense bug; please report it' });
  };
  if (!rule) return forbid('subcommand not allowlisted');
  const flags: string[] = [];
  const positional: string[] = [];
  let endOfOptions = false;
  for (const arg of rest) {
    if (endOfOptions) {
      positional.push(arg);
    } else if (arg === '--end-of-options' || arg === '--') {
      endOfOptions = true;
    } else if (arg.startsWith('-')) {
      const ok = rule.flags.some((f) => (f.endsWith('=') ? arg.startsWith(f) : arg === f));
      if (!ok) forbid(`flag ${arg}`);
      flags.push(arg);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length > rule.maxPositional) forbid('too many arguments');
  if (rule.check && !rule.check(flags, positional)) forbid('argument shape');
}

const STRIPPED_ENV = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT',
  'GIT_EXTERNAL_DIFF', 'GIT_PAGER', 'GIT_EDITOR', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_ASKPASS',
];

/** Builds the environment for Git: parent env minus repository-locating variables (SEC-012). */
export function buildGitEnv(parent: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(parent)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (STRIPPED_ENV.includes(upper) || /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(upper)) continue;
    env[key] = value;
  }
  return {
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    PAGER: 'cat',
    GCM_INTERACTIVE: 'never',
    LC_ALL: 'C',
  };
}

async function isExecutable(file: string): Promise<boolean> {
  try {
    const s = await stat(file);
    if (!s.isFile()) return false;
    if (process.platform !== 'win32') await access(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Locates git (TECHNICAL_SPEC.md §7.1). Relative PATH entries and "." are never searched. */
export async function locateGit(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const configured = env.REPOSENSE_GIT_PATH;
  if (configured) {
    if (path.isAbsolute(configured) && (await isExecutable(configured))) return configured;
    throw new RepoSenseError('E_GIT_NOT_FOUND', `REPOSENSE_GIT_PATH is not an absolute path to an executable: ${configured}`, {
      hint: 'set REPOSENSE_GIT_PATH to the absolute path of git, or unset it',
    });
  }
  const pathValue = env.PATH ?? env.Path ?? '';
  const names = process.platform === 'win32' ? ['git.exe'] : ['git'];
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (await isExecutable(candidate)) return candidate;
    }
  }
  throw new RepoSenseError('E_GIT_NOT_FOUND', 'Git was not found on PATH', {
    hint: 'install Git 2.30 or newer, or set REPOSENSE_GIT_PATH to its absolute path',
  });
}

export function parseGitVersion(output: string): [number, number, number] | null {
  const m = /git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(output);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

function atLeast(v: readonly number[], min: readonly number[]): boolean {
  for (let i = 0; i < min.length; i++) {
    const a = v[i] ?? 0;
    const b = min[i] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}

export interface GitResult {
  stdout: Buffer;
  stderr: string;
  exitCode: number;
}

export interface GitRunnerOptions {
  timeoutMs?: number;
  concurrency?: number;
  env?: NodeJS.ProcessEnv;
  /** Test hook: called with every argument list that passed the allowlist. */
  onInvoke?: (args: readonly string[]) => void;
}

export class GitRunner {
  readonly gitPath: string;
  readonly version: string;
  readonly capabilities: { aheadBehind: boolean; worktreeListZ: boolean };
  private readonly timeoutMs: number;
  private readonly env: Record<string, string>;
  private readonly onInvoke: ((args: readonly string[]) => void) | undefined;
  private readonly maxConcurrent: number;
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  private constructor(gitPath: string, version: [number, number, number], options: GitRunnerOptions) {
    this.gitPath = gitPath;
    this.version = version.join('.');
    this.capabilities = {
      aheadBehind: atLeast(version, [2, 41, 0]),
      worktreeListZ: atLeast(version, [2, 36, 0]),
    };
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.maxConcurrent = options.concurrency ?? 4;
    this.env = buildGitEnv(options.env ?? process.env);
    this.onInvoke = options.onInvoke;
  }

  /** Locates git, checks its version (>= 2.30) and returns a runner. Exit code 4 on failure. */
  static async create(options: GitRunnerOptions = {}): Promise<GitRunner> {
    const gitPath = await locateGit(options.env ?? process.env);
    const probe = await execa(gitPath, ['version'], {
      shell: false, reject: false, stdin: 'ignore', timeout: options.timeoutMs ?? 10_000,
      env: buildGitEnv(options.env ?? process.env), extendEnv: false, windowsHide: true,
    });
    const version = parseGitVersion(String(probe.stdout));
    if (!version) {
      throw new RepoSenseError('E_GIT_NOT_FOUND', `could not run Git at ${gitPath}`, {
        hint: 'check the Git installation or set REPOSENSE_GIT_PATH',
      });
    }
    if (!atLeast(version, MIN_VERSION)) {
      throw new RepoSenseError('E_GIT_UNSUPPORTED', `Git ${version.join('.')} is older than the minimum supported version 2.30`, {
        hint: 'upgrade Git to 2.30 or newer',
      });
    }
    return new GitRunner(gitPath, version, options);
  }

  private async acquire(): Promise<void> {
    if (this.running < this.maxConcurrent) {
      this.running++;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.running--;
  }

  /** Runs an allowlisted Git command. Non-zero exit codes are returned, not thrown. */
  async run(cwd: string, args: readonly string[]): Promise<GitResult> {
    assertAllowed(args);
    this.onInvoke?.(args);
    const fullArgs = [...HARDENING_ARGS, ...args];
    await this.acquire();
    try {
      const result = await execa(this.gitPath, fullArgs, {
        cwd,
        shell: false,
        env: this.env,
        extendEnv: false,
        stdin: 'ignore',
        timeout: this.timeoutMs,
        killSignal: 'SIGTERM',
        forceKillAfterDelay: 1000,
        maxBuffer: 32 * 1024 * 1024,
        encoding: 'buffer',
        stripFinalNewline: false,
        reject: false,
        windowsHide: true,
      });
      if (result.timedOut) {
        throw new RepoSenseError('E_GIT_TIMEOUT', `git ${args[0] ?? ''} timed out after ${this.timeoutMs} ms`, {
          hint: 'increase --timeout or reduce the scope (e.g. --max-branches, --no-untracked)',
        });
      }
      if (result.exitCode === undefined) {
        throw new RepoSenseError('E_GIT_FAILED', `git ${args[0] ?? ''} could not be started: ${result.shortMessage}`, { hint: 'check that Git runs from this shell' });
      }
      return {
        stdout: Buffer.from(result.stdout),
        stderr: Buffer.from(result.stderr).toString('utf8'),
        exitCode: result.exitCode,
      };
    } finally {
      this.release();
    }
  }

  /** Runs and returns UTF-8 stdout; throws E_GIT_FAILED on a non-zero exit code. */
  async text(cwd: string, args: readonly string[]): Promise<string> {
    const result = await this.run(cwd, args);
    if (result.exitCode !== 0) {
      throw new RepoSenseError('E_GIT_FAILED', `git ${args[0] ?? ''} failed (exit ${result.exitCode}): ${firstLine(result.stderr)}`, { hint: 'rerun with --debug for details' });
    }
    return result.stdout.toString('utf8');
  }
}

export function firstLine(text: string): string {
  return text.split(/\r?\n/).find((l) => l.trim() !== '')?.trim() ?? '';
}

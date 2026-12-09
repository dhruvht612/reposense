// Synthetic repository builder for integration tests (TESTING.md §5.1). Fixtures are the only
// place in the test suite that may mutate Git state. This helper uses Git directly rather than
// GitRunner so that fixture setup cannot be affected by the production allowlist.
import { execa } from 'execa';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Fixed start so commit timestamps are identical on every run and every platform. */
const BASE_EPOCH_SECONDS = Date.UTC(2024, 0, 1) / 1000;
const DAY_SECONDS = 86_400;

export interface GitResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface CreateRepoOptions {
  /** Directory name inside the temporary base directory; also the repository name. */
  name?: string;
  /** Initial branch. Defaults to `main`. */
  defaultBranch?: string;
  /** Additional `key = value` lines appended to the isolated global Git config. */
  gitConfig?: Record<string, string>;
}

export interface CommitOptions {
  /** Override the deterministic timestamp for this commit. */
  date?: Date | string;
  allowEmpty?: boolean;
}

export interface SyntheticRepo {
  /** Absolute path to the worktree root. */
  readonly root: string;
  /** Temporary directory containing the worktree, home, Git config and remote fixtures. */
  readonly baseDir: string;
  /** Isolated environment (GIT_CONFIG_GLOBAL, HOME, TZ, ...) for every Git invocation. */
  readonly env: Record<string, string>;
  /** Runs Git with the isolated environment, throwing on a non-zero exit. */
  git(...args: string[]): Promise<GitResult>;
  /** Runs Git expecting it may fail (a conflicting merge, rebase, ...); the exit code is returned. */
  tryGit(...args: string[]): Promise<GitResult>;
  /** Runs Git and returns trimmed stdout, throwing on a non-zero exit. */
  gitText(...args: string[]): Promise<string>;
  /** Writes (or deletes when the value is null) working-tree files. */
  write(files: Record<string, string | null>): Promise<void>;
  /** Stages everything and commits. Returns the new commit OID. */
  commit(
    message: string,
    files?: Record<string, string | null>,
    options?: CommitOptions,
  ): Promise<string>;
  /** Current HEAD OID. */
  head(): Promise<string>;
  /** Current branch name. */
  branch(): Promise<string>;
  /** Creates a bare remote and adds it as `name` (default `origin`). Returns its path. */
  addBareRemote(name?: string): Promise<string>;
  push(remote: string, branch: string, options?: { setUpstream?: boolean }): Promise<void>;
  fetch(remote?: string, options?: { prune?: boolean }): Promise<void>;
  /** Points `refs/remotes/<remote>/HEAD` at the remote branch without fetching. */
  remoteSetHead(remote: string, branch: string): Promise<void>;
  checkoutNew(branch: string): Promise<void>;
  checkout(ref: string): Promise<void>;
  tag(name: string, message?: string): Promise<void>;
  /** Removes the entire temporary base directory. */
  cleanup(): Promise<void>;
}

const STRIPPED_ENV = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
];

function resolveGit(): string {
  const configured = process.env.REPOSENSE_GIT_PATH;
  if (configured && path.isAbsolute(configured) && existsSync(configured)) return configured;
  const pathValue = process.env.PATH ?? process.env.Path ?? '';
  const names = process.platform === 'win32' ? ['git.exe', 'git.cmd', 'git.bat'] : ['git'];
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  // Let execa produce the platform's normal "not found" error if Git is genuinely absent.
  return process.platform === 'win32' ? 'git.exe' : 'git';
}

const GIT = resolveGit();

function isolatedEnv(baseDir: string, configPath: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (STRIPPED_ENV.includes(upper) || /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(upper)) continue;
    env[key] = value;
  }
  return {
    ...env,
    GIT_CONFIG_GLOBAL: configPath,
    GIT_CONFIG_NOSYSTEM: '1',
    HOME: path.join(baseDir, 'home'),
    USERPROFILE: path.join(baseDir, 'home'),
    REPOSENSE_HOME: path.join(baseDir, 'reposense-home'),
    LC_ALL: 'C',
    LANG: 'C',
    TZ: 'UTC',
    NO_COLOR: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    PAGER: 'cat',
  };
}

function gitDate(value: Date | string): string {
  if (typeof value === 'string') return value;
  return `@${Math.floor(value.getTime() / 1000)} +0000`;
}

async function runGit(
  cwd: string,
  env: Record<string, string>,
  args: string[],
  options: { allowFailure?: boolean; date?: Date | string } = {},
): Promise<GitResult> {
  const childEnv = { ...env };
  if (options.date !== undefined) {
    const stamp = gitDate(options.date);
    childEnv.GIT_AUTHOR_DATE = stamp;
    childEnv.GIT_COMMITTER_DATE = stamp;
  }
  const result = await execa(GIT, args, {
    cwd,
    env: childEnv,
    extendEnv: false,
    shell: false,
    stdin: 'ignore',
    timeout: 30_000,
    killSignal: 'SIGTERM',
    forceKillAfterDelay: 1_000,
    maxBuffer: 16 * 1024 * 1024,
    encoding: 'utf8',
    reject: false,
    windowsHide: true,
  });
  const stdout = typeof result.stdout === 'string' ? result.stdout : '';
  const stderr = typeof result.stderr === 'string' ? result.stderr : '';
  if (result.exitCode !== 0 && options.allowFailure !== true) {
    throw new Error(`git ${args.join(' ')} failed (${result.exitCode}): ${stderr || stdout}`);
  }
  return { stdout, stderr, exitCode: result.exitCode ?? 0 };
}

export async function createRepo(options: CreateRepoOptions = {}): Promise<SyntheticRepo> {
  const defaultBranch = options.defaultBranch ?? 'main';
  const baseDir = await mkdtemp(path.join(os.tmpdir(), 'reposense-test-'));
  const root = path.join(baseDir, options.name ?? 'repo');
  // Git < 2.32 ignores GIT_CONFIG_GLOBAL and reads $HOME/.gitconfig; use the same file for both.
  const configPath = path.join(baseDir, 'home', '.gitconfig');

  await mkdir(root, { recursive: true });
  await mkdir(path.join(baseDir, 'home'), { recursive: true });

  const configLines = [
    '[user]',
    '\tname = RepoSense Test',
    '\temail = test@example.invalid',
    '[init]',
    `\tdefaultBranch = ${defaultBranch}`,
    '[core]',
    '\tautocrlf = false',
    '\tfileMode = false',
    '[commit]',
    '\tgpgsign = false',
    '[tag]',
    '\tgpgsign = false',
  ];
  for (const [key, value] of Object.entries(options.gitConfig ?? {})) {
    const dot = key.indexOf('.');
    const section = dot === -1 ? key : key.slice(0, dot);
    const name = dot === -1 ? 'value' : key.slice(dot + 1);
    configLines.push(`[${section}]`, `\t${name} = ${value}`);
  }
  await writeFile(configPath, `${configLines.join('\n')}\n`, 'utf8');

  const env = isolatedEnv(baseDir, configPath);
  let commitCounter = 0;

  const api: SyntheticRepo = {
    root,
    baseDir,
    env,

    async git(...args) {
      return runGit(root, env, args);
    },

    async tryGit(...args) {
      return runGit(root, env, args, { allowFailure: true });
    },

    async gitText(...args) {
      const result = await runGit(root, env, args);
      return result.stdout.trim();
    },

    async write(files) {
      for (const [relative, content] of Object.entries(files)) {
        const target = path.join(root, relative);
        if (content === null) {
          await rm(target, { force: true });
          continue;
        }
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, content, 'utf8');
      }
    },

    async commit(message, files = {}, commitOptions = {}) {
      await api.write(files);
      await runGit(root, env, ['add', '--all']);
      const date =
        commitOptions.date ?? new Date((BASE_EPOCH_SECONDS + commitCounter * DAY_SECONDS) * 1000);
      commitCounter++;
      await runGit(
        root,
        env,
        ['commit', '--no-gpg-sign', '--no-verify', '--allow-empty', '-m', message],
        { date },
      );
      return api.head();
    },

    async head() {
      return api.gitText('rev-parse', 'HEAD');
    },

    async branch() {
      return api.gitText('rev-parse', '--abbrev-ref', 'HEAD');
    },

    async addBareRemote(name = 'origin') {
      const remoteDir = path.join(baseDir, 'remotes', `${name}.git`);
      await mkdir(path.dirname(remoteDir), { recursive: true });
      await runGit(baseDir, env, ['init', '--bare', '-b', defaultBranch, remoteDir]);
      await runGit(root, env, ['remote', 'add', name, remoteDir]);
      return remoteDir;
    },

    async push(remote, branch, pushOptions = {}) {
      const args = ['push'];
      if (pushOptions.setUpstream) args.push('--set-upstream');
      args.push(remote, branch);
      await runGit(root, env, args);
    },

    async fetch(remote = 'origin', fetchOptions = {}) {
      const args = ['fetch'];
      if (fetchOptions.prune) args.push('--prune');
      args.push(remote);
      await runGit(root, env, args);
    },

    async remoteSetHead(remote, branch) {
      await runGit(root, env, ['remote', 'set-head', remote, branch]);
    },

    async checkoutNew(branch) {
      await runGit(root, env, ['checkout', '-b', branch]);
    },

    async checkout(ref) {
      await runGit(root, env, ['checkout', ref]);
    },

    async tag(name, message) {
      if (message === undefined) {
        await runGit(root, env, ['tag', name]);
      } else {
        await runGit(root, env, ['tag', '-a', '-m', message, name]);
      }
    },

    async cleanup() {
      await rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };

  await runGit(root, env, ['init', '-b', defaultBranch]);
  return api;
}

// Configuration resolution (TECHNICAL_SPEC.md §11): defaults < user config < --config file <
// repository config (restricted keys) < environment < CLI flags.
import { lstat, mkdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  RepoConfigSchema,
  UserConfigSchema,
  type EffectiveConfig,
  type UserConfig,
} from '../schemas/config.js';
import { RepoSenseError } from '../schemas/errors.js';

export const DEFAULTS: EffectiveConfig = {
  defaultBranch: null,
  baseRef: 'remote',
  branches: { maxBranches: 50, staleDays: 30, ignore: [] },
  history: { defaultSince: '7d', maxCount: 50 },
  scan: { recentCommits: 10, record: true },
  workingTree: { untracked: 'normal', maxFiles: 200 },
  remote: { freshHours: 24, staleDays: 7 },
  git: { commandTimeoutMs: 10_000, concurrency: 4 },
  hook: { budgetMs: 5000, commandTimeoutMs: 3000 },
  claude: { maxChars: 4000 },
  storage: { retentionDays: 90, maxScansPerWorktree: 200, recordPaths: true },
};

const MAX_CONFIG_BYTES = 256 * 1024;

/** RepoSense home directory (TECHNICAL_SPEC.md §11.1). Not created here. */
export function resolveHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.REPOSENSE_HOME;
  if (override) {
    if (!path.isAbsolute(override)) {
      throw new RepoSenseError('E_CONFIG_INVALID', `REPOSENSE_HOME must be an absolute path: ${override}`, { hint: 'set REPOSENSE_HOME to an absolute path or unset it' });
    }
    return override;
  }
  if (process.platform === 'win32') {
    return path.join(env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'reposense');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'reposense');
  }
  const xdg = env.XDG_DATA_HOME;
  return path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), '.local', 'share'), 'reposense');
}

/** Creates the home directory with owner-only permissions where supported (SEC-008). */
export async function ensureHome(home: string): Promise<void> {
  await mkdir(home, { recursive: true, mode: 0o700 });
}

async function readJsonFile<T>(file: string, schema: z.ZodType<T>, options: { rejectSymlink: boolean }): Promise<T | null> {
  let info;
  try {
    info = await lstat(file);
  } catch {
    return null;
  }
  if (options.rejectSymlink && info.isSymbolicLink()) {
    throw new RepoSenseError('E_CONFIG_INVALID', `config file is a symbolic link and was not read: ${file}`, {
      hint: 'replace the symlink with a regular file',
    });
  }
  if (!info.isFile() && !info.isSymbolicLink()) return null;
  if (info.size > MAX_CONFIG_BYTES) {
    throw new RepoSenseError('E_CONFIG_INVALID', `config file is larger than 256 KiB: ${file}`, { hint: 'fix or remove the file; the keys are listed in docs/CLI_REFERENCE.md' });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    throw new RepoSenseError('E_CONFIG_INVALID', `config file is not valid JSON: ${file}`, { cause: error, hint: 'fix the JSON syntax or remove the file' });
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue?.path.join('.') ?? '';
    const what = issue?.code === 'unrecognized_keys' ? `unknown key "${issue.keys.join('", "')}"` : (issue?.message ?? 'invalid');
    throw new RepoSenseError('E_CONFIG_INVALID', `invalid config ${file}${where ? ` at "${where}"` : ''}: ${what}`, { hint: 'fix or remove the file; the keys are listed in docs/CLI_REFERENCE.md' });
  }
  return result.data;
}

type Plain = Record<string, unknown>;
function isPlain(v: unknown): v is Plain {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function deepMerge<T>(base: T, layer: unknown): T {
  if (!isPlain(layer) || !isPlain(base)) return base;
  const out: Plain = { ...base };
  for (const [key, value] of Object.entries(layer)) {
    if (value === undefined || key === '$schema') continue;
    out[key] = isPlain(value) && isPlain(out[key]) ? deepMerge(out[key], value) : value;
  }
  return out as T;
}

export interface ConfigSources {
  home: string;
  /** Extra user config file (--config). */
  configPath?: string | undefined;
  env?: NodeJS.ProcessEnv;
  /** CLI flag overrides (highest precedence). */
  overrides?: UserConfig;
}

/** Loads user-level configuration (no repository config yet). */
export async function loadUserConfig(sources: ConfigSources): Promise<EffectiveConfig> {
  let config = deepMerge(DEFAULTS, await readJsonFile(path.join(sources.home, 'config.json'), UserConfigSchema, { rejectSymlink: false }));
  if (sources.configPath) {
    const extra = await readJsonFile(path.resolve(sources.configPath), UserConfigSchema, { rejectSymlink: false });
    if (!extra) throw new RepoSenseError('E_CONFIG_INVALID', `config file not found: ${sources.configPath}`, { hint: 'check the --config path' });
    config = deepMerge(config, extra);
  }
  return config;
}

/** Applies repository config (restricted keys, regular file only), environment and flags. */
export async function applyRepositoryConfig(
  user: EffectiveConfig,
  worktreeRoot: string,
  sources: Pick<ConfigSources, 'env' | 'overrides'>,
): Promise<EffectiveConfig> {
  const repo = await readJsonFile(path.join(worktreeRoot, '.reposense.json'), RepoConfigSchema, { rejectSymlink: true });
  let config = deepMerge(user, repo);
  const env = sources.env ?? process.env;
  if (env.REPOSENSE_NO_RECORD === '1') config = deepMerge(config, { scan: { record: false } });
  return deepMerge(config, sources.overrides ?? {});
}

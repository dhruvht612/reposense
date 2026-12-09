// `reposense install claude` / `uninstall claude` (FR-053, FR-054, SEC-011, SEC-013;
// docs/CLAUDE_INTEGRATION.md §7-8). Planning is separate from applying so --dry-run prints
// exactly what would be written. All writes: refuse symlinks, back up, write atomically.
import { createHash, randomBytes } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { access, lstat, mkdir, open, readFile, rename, rm, rmdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOL_VERSION } from '../../core/use-cases.js';
import { RepoSenseError } from '../../schemas/errors.js';
import { HOOK_SUBCOMMAND, mergeInstall, mergeUninstall, serializeLike } from './settings-merge.js';
import { SKILL_TEMPLATE } from './skill-template.js';

export type Scope = 'user' | 'project';

export interface Targets {
  scope: Scope;
  /** `.claude` directory [VERIFY V-01]. */
  claudeDir: string;
  settingsPath: string;
  skillDir: string;
  skillPath: string;
  manifestPath: string;
  backupDir: string;
}

export function resolveTargets(scope: Scope, options: { home: string; userHome?: string; projectRoot?: string }): Targets {
  const base = scope === 'user' ? (options.userHome ?? os.homedir()) : options.projectRoot;
  if (!base) throw new RepoSenseError('E_INSTALL_FAILED', 'project scope requires a repository root', { hint: 'run inside a Git repository or use --scope user' });
  const claudeDir = path.join(base, '.claude');
  const suffix = scope === 'user' ? 'user' : `project-${createHash('sha256').update(path.resolve(base)).digest('hex').slice(0, 12)}`;
  return {
    scope,
    claudeDir,
    settingsPath: path.join(claudeDir, 'settings.json'),
    skillDir: path.join(claudeDir, 'skills', 'reposense'),
    skillPath: path.join(claudeDir, 'skills', 'reposense', 'SKILL.md'),
    manifestPath: path.join(options.home, 'integrations', `claude-${suffix}.json`),
    backupDir: path.join(options.home, 'backups'),
  };
}

/**
 * Hook command form (OQ-11): the bare command when `reposense` is on PATH, otherwise the
 * absolute node + entry-point form. PATH is searched like Git's (absolute entries only).
 */
export async function resolveHookCommand(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  // The plugin bundle has REPOSENSE_PLUGIN_BUNDLE compiled in (plugin.vite.config.ts, ADR-0008).
  // The plugin already registers the hook, and its cache path changes on every update, so a
  // settings entry would run twice and then break.
  if ((env.REPOSENSE_PLUGIN_BUNDLE ?? process.env.REPOSENSE_PLUGIN_BUNDLE) === '1') {
    throw new RepoSenseError('E_INSTALL_FAILED', 'RepoSense is running as a Claude Code plugin, which already provides the hook and skill', {
      hint: 'manage the plugin with /plugin; `reposense install claude` is for the npm package',
    });
  }
  const names = process.platform === 'win32' ? ['reposense.cmd', 'reposense.exe', 'reposense'] : ['reposense'];
  for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    for (const name of names) {
      try {
        const file = path.join(dir, name);
        if ((await stat(file)).isFile()) {
          if (process.platform !== 'win32') await access(file, fsConstants.X_OK);
          return `reposense ${HOOK_SUBCOMMAND}`;
        }
      } catch {
        // not here
      }
    }
  }
  const entry = fileURLToPath(new URL('../../cli/index.js', import.meta.url));
  return `"${process.execPath}" "${entry}" ${HOOK_SUBCOMMAND}`;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

interface Manifest {
  version: 1;
  toolVersion: string;
  scope: Scope;
  settingsPath: string;
  hookCommand: string | null;
  createdHooks: boolean;
  createdSessionStart: boolean;
  skillFiles: { path: string; sha256: string }[];
  installedAt: string;
}

/** Fails if `p` or any existing ancestor below `stop` is a symbolic link (SEC-013). */
async function assertNoSymlink(p: string, stop: string): Promise<void> {
  let current = path.resolve(p);
  const end = path.resolve(stop);
  while (current !== end && path.dirname(current) !== current) {
    try {
      if ((await lstat(current)).isSymbolicLink()) {
        throw new RepoSenseError('E_INSTALL_FAILED', `refusing to write through a symbolic link: ${current}`, {
          hint: 'replace the symlink with a regular file or directory, or install at another scope',
        });
      }
    } catch (error) {
      if (error instanceof RepoSenseError) throw error;
    }
    current = path.dirname(current);
  }
}

async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new RepoSenseError('E_INSTALL_FAILED', `cannot read ${file}: ${(error as Error).message}`, { cause: error, hint: 'check the file permissions' });
  }
}

function parseSettings(text: string | null, file: string): Record<string, unknown> {
  if (text === null || text.trim() === '') return {};
  try {
    const value = JSON.parse(text) as unknown;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('not an object');
    return value as Record<string, unknown>;
  } catch {
    throw new RepoSenseError('E_INSTALL_FAILED', `${file} is not valid JSON; nothing was changed`, {
      hint: 'fix the file (comments are not supported) and run the command again',
    });
  }
}

/** Temp file in the same directory + fsync + rename, so readers never see a partial file. */
async function writeAtomic(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.reposense-${randomBytes(6).toString('hex')}.tmp`;
  const handle = await open(tmp, 'wx', 0o600);
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}

export interface PlanStep {
  action: 'create' | 'modify' | 'unchanged' | 'skip' | 'backup' | 'delete';
  path: string;
  detail: string;
}

export interface Plan {
  targets: Targets;
  steps: PlanStep[];
  warnings: string[];
  /** True when applying would change nothing. */
  noop: boolean;
  apply(): Promise<void>;
}

export interface InstallOptions {
  targets: Targets;
  hook: boolean;
  skill: boolean;
  command: string;
  now?: Date;
}

function stamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

async function readManifest(file: string): Promise<Manifest | null> {
  const text = await readText(file);
  if (text === null) return null;
  try {
    return JSON.parse(text) as Manifest;
  } catch {
    return null;
  }
}

export async function planInstall(options: InstallOptions): Promise<Plan> {
  const { targets } = options;
  const now = options.now ?? new Date();
  const root = path.dirname(targets.claudeDir);
  await assertNoSymlink(targets.settingsPath, root);
  await assertNoSymlink(targets.skillPath, root);
  const steps: PlanStep[] = [];
  const warnings: string[] = [];
  const previous = await readManifest(targets.manifestPath);
  const writes: (() => Promise<void>)[] = [];

  let createdHooks = previous?.createdHooks ?? false;
  let createdSessionStart = previous?.createdSessionStart ?? false;
  if (options.hook) {
    const originalText = await readText(targets.settingsPath);
    const original = parseSettings(originalText, targets.settingsPath);
    let merged;
    try {
      merged = mergeInstall(original, options.command);
    } catch (error) {
      throw new RepoSenseError('E_INSTALL_FAILED', `${targets.settingsPath}: ${(error as Error).message}; nothing was changed`, { hint: 'check the file permissions and rerun' });
    }
    if (!previous) {
      createdHooks = merged.createdHooks;
      createdSessionStart = merged.createdSessionStart;
    }
    if (merged.changed) {
      steps.push({
        action: originalText === null ? 'create' : 'modify',
        path: targets.settingsPath,
        detail: `+ hooks.SessionStart[]: { type: "command", command: ${JSON.stringify(options.command)}, timeout: 10 }`,
      });
      const backup = path.join(targets.backupDir, `claude-settings-${targets.scope}-${stamp(now)}.json`);
      if (originalText !== null) steps.push({ action: 'backup', path: backup, detail: 'copy of the current settings file' });
      writes.push(async () => {
        if (originalText !== null) await writeAtomic(backup, originalText);
        await writeAtomic(targets.settingsPath, serializeLike(merged.settings, originalText));
      });
    } else {
      steps.push({ action: 'unchanged', path: targets.settingsPath, detail: 'RepoSense hook already installed' });
    }
  }

  const skillFiles: Manifest['skillFiles'] = [];
  if (options.skill) {
    const existing = await readText(targets.skillPath);
    const templateHash = sha256(SKILL_TEMPLATE);
    const ownedHash = previous?.skillFiles.find((f) => f.path === targets.skillPath)?.sha256;
    if (existing === null) {
      steps.push({ action: 'create', path: targets.skillPath, detail: 'the /reposense skill (pre-approves read-only "reposense" commands)' });
      writes.push(() => writeAtomic(targets.skillPath, SKILL_TEMPLATE));
      skillFiles.push({ path: targets.skillPath, sha256: templateHash });
    } else if (sha256(existing) === templateHash) {
      steps.push({ action: 'unchanged', path: targets.skillPath, detail: 'skill is up to date' });
      skillFiles.push({ path: targets.skillPath, sha256: templateHash });
    } else if (ownedHash && sha256(existing) === ownedHash) {
      steps.push({ action: 'modify', path: targets.skillPath, detail: 'update the RepoSense-installed skill to this version' });
      writes.push(() => writeAtomic(targets.skillPath, SKILL_TEMPLATE));
      skillFiles.push({ path: targets.skillPath, sha256: templateHash });
    } else {
      steps.push({ action: 'skip', path: targets.skillPath, detail: 'a different SKILL.md exists and was not overwritten' });
      warnings.push(`${targets.skillPath} was not installed by RepoSense (or was modified); remove it yourself to install the RepoSense skill.`);
    }
  }

  if (targets.scope === 'project') {
    warnings.push('Project scope: .claude/ is usually committed, so collaborators using Claude Code here will run the RepoSense hook if they have RepoSense installed.');
  }
  const noop = writes.length === 0;
  const manifest: Manifest = {
    version: 1,
    toolVersion: TOOL_VERSION,
    scope: targets.scope,
    settingsPath: targets.settingsPath,
    hookCommand: options.hook ? options.command : (previous?.hookCommand ?? null),
    createdHooks,
    createdSessionStart,
    skillFiles: options.skill ? skillFiles : (previous?.skillFiles ?? []),
    installedAt: now.toISOString(),
  };
  return {
    targets,
    steps,
    warnings,
    noop,
    async apply() {
      for (const write of writes) await write();
      if (!noop || !previous) await writeAtomic(targets.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      if (options.hook) {
        const check = parseSettings(await readText(targets.settingsPath), targets.settingsPath);
        if (mergeInstall(check, options.command).changed) {
          throw new RepoSenseError('E_INSTALL_FAILED', `verification failed: hook entry not found in ${targets.settingsPath}`, { hint: 'run `reposense install --dry-run` and check the settings file' });
        }
      }
    },
  };
}

export async function planUninstall(options: { targets: Targets; now?: Date }): Promise<Plan> {
  const { targets } = options;
  const now = options.now ?? new Date();
  const root = path.dirname(targets.claudeDir);
  await assertNoSymlink(targets.settingsPath, root);
  await assertNoSymlink(targets.skillPath, root);
  const manifest = await readManifest(targets.manifestPath);
  const steps: PlanStep[] = [];
  const warnings: string[] = [];
  const writes: (() => Promise<void>)[] = [];

  const originalText = await readText(targets.settingsPath);
  if (originalText !== null) {
    const original = parseSettings(originalText, targets.settingsPath);
    const merged = mergeUninstall(original, manifest);
    if (merged.changed) {
      const backup = path.join(targets.backupDir, `claude-settings-${targets.scope}-${stamp(now)}.json`);
      steps.push({ action: 'modify', path: targets.settingsPath, detail: '- RepoSense SessionStart hook entry' });
      steps.push({ action: 'backup', path: backup, detail: 'copy of the current settings file' });
      writes.push(async () => {
        await writeAtomic(backup, originalText);
        await writeAtomic(targets.settingsPath, serializeLike(merged.settings, originalText));
      });
    }
  }

  const owned = manifest?.skillFiles.find((f) => f.path === targets.skillPath);
  const skillText = await readText(targets.skillPath);
  if (skillText !== null) {
    if (owned && sha256(skillText) === owned.sha256) {
      steps.push({ action: 'delete', path: targets.skillPath, detail: 'the RepoSense-installed skill' });
      writes.push(async () => {
        await rm(targets.skillPath);
        // Remove skills/reposense and skills/ only if empty.
        await rmdir(targets.skillDir).catch(() => undefined);
        await rmdir(path.dirname(targets.skillDir)).catch(() => undefined);
      });
    } else if (owned) {
      steps.push({ action: 'skip', path: targets.skillPath, detail: 'modified since installation; kept' });
      warnings.push(`${targets.skillPath} was modified after installation and was kept; delete it yourself if you no longer need it.`);
    }
  }
  if (manifest) {
    steps.push({ action: 'delete', path: targets.manifestPath, detail: 'install manifest (backups are kept)' });
    writes.push(() => rm(targets.manifestPath, { force: true }));
  }
  return {
    targets,
    steps,
    warnings,
    noop: writes.length === 0,
    async apply() {
      for (const write of writes) await write();
    },
  };
}

export function renderPlan(plan: Plan, title: string, dryRun: boolean): string {
  const lines = [`${title} (scope: ${plan.targets.scope})`];
  for (const s of plan.steps) lines.push(`  ${s.action.padEnd(9)} ${s.path}`, `            ${s.detail}`);
  for (const w of plan.warnings) lines.push(`  warning: ${w}`);
  if (dryRun) lines.push('Dry run: no files written.');
  return `${lines.join('\n')}\n`;
}

// Installer/uninstaller against temporary directories (AC-028, AC-029, AC-030, SEC-011, SEC-013).
// Nothing here touches the real ~/.claude: every path is inside a temp directory.
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planInstall, planUninstall, resolveTargets, type Targets } from '../../src/integrations/claude/install.js';
import { SKILL_TEMPLATE } from '../../src/integrations/claude/skill-template.js';

const CMD = 'reposense hook claude-session-start';
let base: string;
let targets: Targets;

const readJson = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
const exists = async (file: string) => readFile(file).then(() => true, () => false);

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'reposense-install-'));
  targets = resolveTargets('user', { home: path.join(base, 'rs-home'), userHome: path.join(base, 'user') });
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const install = async (opts: { hook?: boolean; skill?: boolean } = {}) => {
  const plan = await planInstall({ targets, hook: opts.hook ?? true, skill: opts.skill ?? true, command: CMD });
  await plan.apply();
  return plan;
};

describe('install claude', () => {
  it('AC-028/AC-029: installs hook, skill and manifest into a fresh home', async () => {
    const plan = await install();
    expect(plan.steps.map((s) => s.action)).toEqual(['create', 'create']);
    expect(await readJson(targets.settingsPath)).toEqual({
      hooks: { SessionStart: [{ hooks: [{ type: 'command', command: CMD, timeout: 10 }] }] },
    });
    const skill = await readFile(targets.skillPath, 'utf8');
    expect(skill).toBe(SKILL_TEMPLATE);
    expect(skill).toMatch(/^---\nname: reposense\ndescription: .+\nallowed-tools: Bash\(reposense \*\)\n---\n/);
    const manifest = await readJson(targets.manifestPath);
    expect(manifest).toMatchObject({ scope: 'user', hookCommand: CMD, createdHooks: true, createdSessionStart: true });
  });

  it('AC-028: the skill only references commands the CLI provides', () => {
    const commands = [...SKILL_TEMPLATE.matchAll(/`reposense ([a-z-]+)/g)].map((m) => m[1]);
    expect(new Set(commands)).toEqual(new Set(['scan', 'status', 'branches', 'compare', 'history', 'since-last-session', 'dashboard']));
  });

  it('AC-029: dry run (plan without apply) writes nothing', async () => {
    const plan = await planInstall({ targets, hook: true, skill: true, command: CMD });
    expect(plan.noop).toBe(false);
    expect(await exists(targets.settingsPath)).toBe(false);
    expect(await exists(targets.skillPath)).toBe(false);
    expect(await exists(targets.manifestPath)).toBe(false);
  });

  it('AC-029: preserves existing settings, backs them up, and is idempotent', async () => {
    const original = { model: 'opus', hooks: { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'other' }] }] } };
    await mkdir(path.dirname(targets.settingsPath), { recursive: true });
    const originalText = `${JSON.stringify(original, null, 4)}\n`;
    await writeFile(targets.settingsPath, originalText);

    await install();
    const after = await readJson(targets.settingsPath);
    expect(after.model).toBe('opus');
    expect((after.hooks as { SessionStart: unknown[] }).SessionStart[0]).toEqual(original.hooks.SessionStart[0]);
    expect(await readFile(targets.settingsPath, 'utf8')).toMatch(/^\{\n {4}"model"/);
    const backups = await readdir(targets.backupDir);
    expect(backups).toHaveLength(1);
    expect(await readFile(path.join(targets.backupDir, backups[0] ?? ''), 'utf8')).toBe(originalText);

    const firstText = await readFile(targets.settingsPath, 'utf8');
    const second = await planInstall({ targets, hook: true, skill: true, command: CMD });
    expect(second.noop).toBe(true);
    await second.apply();
    expect(await readFile(targets.settingsPath, 'utf8')).toBe(firstText);
  });

  it('AC-029: invalid JSON aborts with E_INSTALL_FAILED and leaves the file unchanged', async () => {
    await mkdir(path.dirname(targets.settingsPath), { recursive: true });
    const text = '{ // comment\n "a": 1 }';
    await writeFile(targets.settingsPath, text);
    await expect(planInstall({ targets, hook: true, skill: true, command: CMD })).rejects.toMatchObject({ code: 'E_INSTALL_FAILED', exitCode: 6 });
    expect(await readFile(targets.settingsPath, 'utf8')).toBe(text);
  });

  it('does not overwrite a SKILL.md it did not install', async () => {
    await mkdir(targets.skillDir, { recursive: true });
    await writeFile(targets.skillPath, 'my own skill');
    const plan = await install();
    expect(plan.steps.find((s) => s.path === targets.skillPath)?.action).toBe('skip');
    expect(plan.warnings.join(' ')).toMatch(/not installed by RepoSense/);
    expect(await readFile(targets.skillPath, 'utf8')).toBe('my own skill');
  });

  it('SEC-013: refuses to write through a symlinked .claude directory', async (ctx) => {
    const elsewhere = path.join(base, 'elsewhere');
    await mkdir(elsewhere, { recursive: true });
    await mkdir(path.dirname(targets.claudeDir), { recursive: true });
    try {
      await symlink(elsewhere, targets.claudeDir, 'junction');
    } catch {
      ctx.skip(); // symlink creation not permitted on this machine
    }
    await expect(planInstall({ targets, hook: true, skill: true, command: CMD })).rejects.toMatchObject({ code: 'E_INSTALL_FAILED' });
    expect(await readdir(elsewhere)).toEqual([]);
  });
});

describe('uninstall claude (AC-030)', () => {
  it('removes only what RepoSense installed', async () => {
    await mkdir(path.dirname(targets.settingsPath), { recursive: true });
    await writeFile(targets.settingsPath, JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'other' }] }] } }));
    await install();
    const plan = await planUninstall({ targets });
    await plan.apply();
    expect(await readJson(targets.settingsPath)).toEqual({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'other' }] }] } });
    expect(await exists(targets.skillPath)).toBe(false);
    expect(await exists(targets.manifestPath)).toBe(false);
  });

  it('removes containers it created, leaving an empty settings object', async () => {
    await install();
    await (await planUninstall({ targets })).apply();
    expect(await readJson(targets.settingsPath)).toEqual({});
  });

  it('keeps a skill modified after installation, with a warning', async () => {
    await install();
    await writeFile(targets.skillPath, `${SKILL_TEMPLATE}\nmy notes\n`);
    const plan = await planUninstall({ targets });
    await plan.apply();
    expect(plan.warnings.join(' ')).toMatch(/modified after installation/);
    expect(await exists(targets.skillPath)).toBe(true);
  });

  it('is a no-op when nothing is installed', async () => {
    expect((await planUninstall({ targets })).noop).toBe(true);
  });
});

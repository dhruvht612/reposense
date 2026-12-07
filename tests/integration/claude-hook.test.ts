// SessionStart hook against a synthetic repository (AC-026, AC-027, AC-032; TESTING.md §4.4).
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleSessionStart, parseHookInput } from '../../src/integrations/claude/hook.js';
import { openDatabase } from '../../src/storage/db.js';
import { assertFingerprintEqual, fingerprint } from '../helpers/fingerprint.js';
import { createRepo, type SyntheticRepo } from '../helpers/repo.js';

let repo: SyntheticRepo;
let outside: string;

beforeAll(async () => {
  repo = await createRepo({ name: 'reposense-hook' });
  await repo.commit('initial', { 'README.md': '# hook\n' });
  await repo.write({ 'notes.txt': 'draft\n' });
  outside = await mkdtemp(path.join(os.tmpdir(), 'reposense-outside-'));
  // The production budget (5 s) is tight on loaded Windows/CI machines. These tests check behavior,
  // not speed, so give the hook room; a timed-out run shows complete="false" (asserted below).
  const home = repo.env.REPOSENSE_HOME ?? '';
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'config.json'), JSON.stringify({ hook: { budgetMs: 60_000, commandTimeoutMs: 30_000 } }));
}, 60_000);

afterAll(async () => {
  await repo?.cleanup();
  await rm(outside, { recursive: true, force: true });
});

const input = (fields: Record<string, unknown>) =>
  JSON.stringify({ session_id: 'sess-1', cwd: repo.root, hook_event_name: 'SessionStart', source: 'startup', ...fields });

async function counts(): Promise<{ scans: number; sessions: number }> {
  const store = await openDatabase({ home: repo.env.REPOSENSE_HOME ?? '' });
  try {
    const scans = (store.db.prepare('SELECT COUNT(*) AS n FROM scans').get() as { n: number }).n;
    const sessions = (store.db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n;
    return { scans, sessions };
  } finally {
    store.close();
  }
}

describe('parseHookInput', () => {
  it('accepts SessionStart input and normalizes unknown sources to startup', () => {
    expect(parseHookInput(input({ source: 'weird' }), {})).toEqual({ sessionId: 'sess-1', cwd: repo.root, source: 'startup' });
  });

  it('rejects invalid JSON, non-objects and other events', () => {
    expect(parseHookInput('{not json', {})).toBeNull();
    expect(parseHookInput('[]', {})).toBeNull();
    expect(parseHookInput(input({ hook_event_name: 'Stop' }), {})).toBeNull();
    expect(parseHookInput('', {})).toBeNull();
  });

  it('falls back to CLAUDE_PROJECT_DIR for a missing or relative cwd and drops unsafe session ids', () => {
    const parsed = parseHookInput(JSON.stringify({ cwd: 'relative', session_id: 'a\nb' }), { CLAUDE_PROJECT_DIR: repo.root });
    expect(parsed).toEqual({ sessionId: null, cwd: repo.root, source: 'startup' });
  });
});

describe('handleSessionStart', { timeout: 120_000 }, () => {
  it('AC-026: emits one JSON object with delimited context and records the scan', async () => {
    const before = await counts();
    const result = await handleSessionStart(input({}), repo.env);
    const payload = JSON.parse(result.stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(result.stdout.trim().split('\n')).toHaveLength(1);
    expect(payload.hookSpecificOutput.hookEventName).toBe('SessionStart');
    expect(payload.hookSpecificOutput.additionalContext).toMatch(/^<reposense-context[^>]*complete="true"[\s\S]*<\/reposense-context>\s*$/);
    expect(payload.hookSpecificOutput.additionalContext.length).toBeLessThanOrEqual(4000 + 200);
    expect((await counts()).scans).toBe(before.scans + 1);
  });

  it('resume of the same session reuses it; clear starts a new session', async () => {
    await handleSessionStart(input({}), repo.env); // ensure sess-1 exists when run on its own
    const before = await counts();
    await handleSessionStart(input({ source: 'resume' }), repo.env);
    const afterResume = await counts();
    expect(afterResume.scans).toBe(before.scans + 1);
    expect(afterResume.sessions).toBe(before.sessions);
    const cleared = await handleSessionStart(input({ source: 'clear' }), repo.env);
    expect((await counts()).sessions).toBe(before.sessions + 1);
    // The cleared session compares against the previous session's scan. Nothing changed, so the
    // baseline must be a real timestamp and no refs may differ (regression: snake_case rows).
    const context = (JSON.parse(cleared.stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
    expect(context).toMatch(/- Baseline: \d{4}-\d{2}-\d{2}T/);
    expect(context).toContain('- Refs: advanced 0, added 0, deleted 0, rewritten 0');
  });

  it('compact re-emits context without recording', async () => {
    const before = await counts();
    const result = await handleSessionStart(input({ source: 'compact' }), repo.env);
    expect(result.stdout).toContain('reposense-context');
    expect((await counts()).scans).toBe(before.scans);
  });

  it('REPOSENSE_NO_RECORD=1 emits context without recording', async () => {
    const before = await counts();
    const result = await handleSessionStart(input({ session_id: 'sess-2' }), { ...repo.env, REPOSENSE_NO_RECORD: '1' });
    expect(result.stdout).toContain('reposense-context');
    expect((await counts()).scans).toBe(before.scans);
  });

  it('AC-027: is silent when disabled, on invalid input, and outside a repository', async () => {
    expect((await handleSessionStart(input({}), { ...repo.env, REPOSENSE_DISABLE: '1' })).stdout).toBe('');
    expect((await handleSessionStart('{oops', repo.env)).stdout).toBe('');
    expect((await handleSessionStart(input({ hook_event_name: 'PreToolUse' }), repo.env)).stdout).toBe('');
    expect((await handleSessionStart(input({ cwd: outside }), repo.env)).stdout).toBe('');
  });

  it('exports the session id to CLAUDE_ENV_FILE only for safe ids', async () => {
    const envFile = path.join(outside, 'claude-env.sh');
    await handleSessionStart(input({ session_id: 'safe-id_1' }), { ...repo.env, CLAUDE_ENV_FILE: envFile });
    await handleSessionStart(input({ session_id: 'x; rm -rf ~' }), { ...repo.env, CLAUDE_ENV_FILE: envFile });
    expect(await readFile(envFile, 'utf8')).toBe('export REPOSENSE_SESSION_ID=safe-id_1\n');
  });

  it('AC-032: leaves the repository unchanged', async () => {
    const before = await fingerprint(repo.root);
    await handleSessionStart(input({ session_id: 'guard' }), repo.env);
    assertFingerprintEqual(before, await fingerprint(repo.root));
  });
});

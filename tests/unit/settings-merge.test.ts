// Unit tests for Claude settings merging (AC-029, AC-030, SEC-011).
import { describe, expect, it } from 'vitest';
import {
  isRepoSenseHookCommand,
  mergeInstall,
  mergeUninstall,
  serializeLike,
} from '../../src/integrations/claude/settings-merge.js';

const CMD = 'reposense hook claude-session-start';
const other = { type: 'command', command: 'other-tool start', timeout: 5 };

describe('isRepoSenseHookCommand', () => {
  it.each([
    'reposense hook claude-session-start',
    'reposense.cmd hook claude-session-start --debug',
    '"C:\\Program Files\\nodejs\\node.exe" "C:\\x\\dist\\cli\\index.js" hook claude-session-start',
    '"/usr/bin/node" "/opt/reposense/dist/cli/index.js" hook claude-session-start',
  ])('matches %s', (cmd) => expect(isRepoSenseHookCommand(cmd)).toBe(true));

  it.each(['other-tool start', 'myreposense hook claude-session-start', 'reposense scan', 42, null])(
    'does not match %s',
    (cmd) => expect(isRepoSenseHookCommand(cmd)).toBe(false),
  );
});

describe('mergeInstall (AC-029)', () => {
  it('creates hooks.SessionStart in empty settings and records what it created', () => {
    const r = mergeInstall({}, CMD);
    expect(r.changed).toBe(true);
    expect(r.createdHooks).toBe(true);
    expect(r.createdSessionStart).toBe(true);
    expect(r.settings).toEqual({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: CMD, timeout: 10 }] }] } });
  });

  it('preserves unrelated keys, hooks and order, and does not mutate the input', () => {
    const original = {
      model: 'x',
      permissions: { allow: ['Bash(ls)'] },
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [other] }], SessionStart: [{ matcher: 'startup', hooks: [other] }] },
    };
    const snapshot = structuredClone(original);
    const r = mergeInstall(original, CMD);
    expect(original).toEqual(snapshot);
    expect(r.createdHooks).toBe(false);
    expect(r.createdSessionStart).toBe(false);
    const { hooks, ...rest } = r.settings as typeof original;
    expect(rest).toEqual({ model: 'x', permissions: { allow: ['Bash(ls)'] } });
    expect(hooks.PreToolUse).toEqual(original.hooks.PreToolUse);
    expect(hooks.SessionStart[0]).toEqual(original.hooks.SessionStart[0]);
    expect(hooks.SessionStart[1]).toEqual({ hooks: [{ type: 'command', command: CMD, timeout: 10 }] });
  });

  it('is idempotent', () => {
    const once = mergeInstall({}, CMD).settings;
    const twice = mergeInstall(once, CMD);
    expect(twice.changed).toBe(false);
    expect(twice.settings).toEqual(once);
  });

  it('updates an existing RepoSense entry in place (absolute -> bare form) and drops duplicates', () => {
    const abs = '"/usr/bin/node" "/opt/rs/dist/cli/index.js" hook claude-session-start';
    const original = {
      hooks: {
        SessionStart: [
          { hooks: [other, { type: 'command', command: abs, timeout: 10 }] },
          { hooks: [{ type: 'command', command: abs }] },
        ],
      },
    };
    const r = mergeInstall(original, CMD);
    expect(r.changed).toBe(true);
    expect(r.settings).toEqual({
      hooks: { SessionStart: [{ hooks: [other, { type: 'command', command: CMD, timeout: 10 }] }, { hooks: [] }] },
    });
  });

  it('rejects settings whose hooks have an unexpected shape', () => {
    expect(() => mergeInstall({ hooks: [] }, CMD)).toThrow(/not an object/);
    expect(() => mergeInstall({ hooks: { SessionStart: {} } }, CMD)).toThrow(/not an array/);
    expect(() => mergeInstall([], CMD)).toThrow(/JSON object/);
  });
});

describe('mergeUninstall (AC-030)', () => {
  it('removes only RepoSense entries and keeps other hooks', () => {
    const installed = mergeInstall({ hooks: { SessionStart: [{ hooks: [other] }] } }, CMD).settings;
    const r = mergeUninstall(installed, { createdHooks: false, createdSessionStart: false });
    expect(r.changed).toBe(true);
    expect(r.settings).toEqual({ hooks: { SessionStart: [{ hooks: [other] }] } });
  });

  it('removes containers only when RepoSense created them', () => {
    const installed = mergeInstall({}, CMD);
    expect(mergeUninstall(installed.settings, installed).settings).toEqual({});
    expect(mergeUninstall(installed.settings, null).settings).toEqual({ hooks: { SessionStart: [] } });
  });

  it('reports no change when nothing is installed', () => {
    expect(mergeUninstall({ a: 1 }, null)).toEqual({ settings: { a: 1 }, changed: false });
  });
});

describe('serializeLike', () => {
  it('keeps indentation unit and CRLF line endings of the original file', () => {
    const original = '{\r\n    "a": 1\r\n}\r\n';
    expect(serializeLike({ a: 1, b: 2 }, original)).toBe('{\r\n    "a": 1,\r\n    "b": 2\r\n}\r\n');
  });

  it('defaults to two spaces and LF', () => {
    expect(serializeLike({ a: 1 }, null)).toBe('{\n  "a": 1\n}\n');
  });
});

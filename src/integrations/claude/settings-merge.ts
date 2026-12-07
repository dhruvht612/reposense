// Pure merge logic for Claude Code settings.json (docs/CLAUDE_INTEGRATION.md §7-8, SEC-011).
// Only entries whose command is RepoSense's hook command are ever added, changed or removed;
// every other key, hook and ordering is preserved.
// [VERIFY V-02] entry shape: hooks.SessionStart[] = { matcher?, hooks: [{ type, command, timeout }] }.

export const HOOK_SUBCOMMAND = 'hook claude-session-start';
/** Seconds [VERIFY V-04]; a safety net above RepoSense's own 5 s budget. */
export const HOOK_TIMEOUT_SECONDS = 10;

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** True for both the bare (`reposense hook …`) and absolute-path command forms. */
export function isRepoSenseHookCommand(command: unknown): boolean {
  return typeof command === 'string' && /(^|[\s"'/\\])(reposense(\.cmd|\.exe)?|index\.js)["']?\s+hook\s+claude-session-start(\s|$)/.test(command);
}

export interface MergeResult {
  settings: Json;
  changed: boolean;
  /** Whether `hooks` / `hooks.SessionStart` did not exist before (recorded in the manifest). */
  createdHooks: boolean;
  createdSessionStart: boolean;
}

export function mergeInstall(original: unknown, command: string): MergeResult {
  if (!isObject(original)) throw new Error('settings.json must contain a JSON object');
  const settings = structuredClone(original);
  const createdHooks = !isObject(settings.hooks);
  if (settings.hooks !== undefined && !isObject(settings.hooks)) throw new Error('"hooks" in settings.json is not an object');
  const hooks = isObject(settings.hooks) ? settings.hooks : (settings.hooks = {});
  if (hooks.SessionStart !== undefined && !Array.isArray(hooks.SessionStart)) throw new Error('"hooks.SessionStart" in settings.json is not an array');
  const createdSessionStart = !Array.isArray(hooks.SessionStart);
  const groups = (Array.isArray(hooks.SessionStart) ? hooks.SessionStart : (hooks.SessionStart = [])) as unknown[];

  const desired = { type: 'command', command, timeout: HOOK_TIMEOUT_SECONDS };
  let found = false;
  let changed = false;
  for (const group of groups) {
    if (!isObject(group) || !Array.isArray(group.hooks)) continue;
    group.hooks = group.hooks.map((h: unknown) => {
      if (!isObject(h) || !isRepoSenseHookCommand(h.command)) return h;
      if (found) {
        changed = true; // duplicate RepoSense entry: dropped below
        return null;
      }
      found = true;
      if (h.type === desired.type && h.command === desired.command && h.timeout === desired.timeout) return h;
      changed = true;
      return { ...h, ...desired };
    }).filter((h: unknown) => h !== null);
  }
  if (!found) {
    groups.push({ hooks: [desired] });
    changed = true;
  }
  return { settings, changed, createdHooks, createdSessionStart };
}

export function mergeUninstall(
  original: unknown,
  created: { createdHooks: boolean; createdSessionStart: boolean } | null,
): { settings: Json; changed: boolean } {
  if (!isObject(original)) throw new Error('settings.json must contain a JSON object');
  const settings = structuredClone(original);
  const hooks = settings.hooks;
  if (!isObject(hooks) || !Array.isArray(hooks.SessionStart)) return { settings, changed: false };
  let changed = false;
  const groups = (hooks.SessionStart as unknown[]).filter((group) => {
    if (!isObject(group) || !Array.isArray(group.hooks)) return true;
    const kept = group.hooks.filter((h: unknown) => !(isObject(h) && isRepoSenseHookCommand(h.command)));
    if (kept.length === group.hooks.length) return true;
    changed = true;
    group.hooks = kept;
    return kept.length > 0; // a matcher group is removed only when it becomes empty
  });
  hooks.SessionStart = groups;
  // Containers are removed only if empty AND RepoSense created them (manifest).
  if (groups.length === 0 && created?.createdSessionStart) delete hooks.SessionStart;
  if (Object.keys(hooks).length === 0 && created?.createdHooks) delete settings.hooks;
  return { settings, changed };
}

/** Serializes like the original file: same indentation unit, line endings and final newline. */
export function serializeLike(value: unknown, originalText: string | null): string {
  const indentMatch = originalText ? /\n([ \t]+)"/.exec(originalText) : null;
  const indent = indentMatch?.[1] ?? '  ';
  const eol = originalText?.includes('\r\n') ? '\r\n' : '\n';
  return JSON.stringify(value, null, indent).replace(/\n/g, eol) + eol;
}

// Untrusted-text handling (SECURITY.md §7-8, SEC-006, SEC-010). Pure functions shared by the core
// (redaction before data enters a report or the database) and formatters (output escaping).

const SECRET_PATTERNS: RegExp[] = [
  /gh[pousr]_[A-Za-z0-9]{36,}/g,
  /github_pat_[A-Za-z0-9_]{22,}/g,
  /glpat-[A-Za-z0-9_-]{20,}/g,
  /xox[abprs]-[A-Za-z0-9-]{10,}/g,
  /(?:AKIA|ASIA)[0-9A-Z]{16}/g,
  /sk-[A-Za-z0-9_-]{20,}/g,
  /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
];
const ASSIGNMENT = /\b(password|passwd|pwd|secret|token|api[_-]?key)(\s*[:=]\s*)\S{6,}/gi;

/** Best-effort secret redaction. Reduces accidental exposure; not a guarantee. */
export function redact(text: string): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, '[REDACTED]');
  return out.replace(ASSIGNMENT, (_m, key: string, sep: string) => `${key}${sep}[REDACTED]`);
}

/** Removes userinfo, query and fragment from URLs; scp-style `git@host:path` is kept. */
export function stripUrlCredentials(url: string): string {
  const m = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*@)?([^?#]*)/i.exec(url);
  return m ? `${m[1]}${m[3]}` : redact(url);
}

// ESC-based sequences (CSI, OSC, other), then remaining C0/C1 controls.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/** Makes repository text safe for single-line terminal/plain-text output. */
export function sanitize(text: string): string {
  return text.replace(ANSI, '').replace(/[\r\n\t]+/g, ' ').replace(CONTROL, '');
}

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

/** Escapes Markdown-significant characters in repository text. */
export function escapeMarkdown(text: string): string {
  return sanitize(text).replace(/([\\|`<>[\]*_])/g, '\\$1');
}

// External input validation (TECHNICAL_SPEC.md §9, SEC-004). Every value that reaches Git or
// storage from a user, the dashboard API or a config file passes through one of these schemas.
import { z } from 'zod';

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const HEX_OID = /^[0-9a-fA-F]{4,64}$/;
const SUFFIX = /^(.*?)((?:[~^][0-9]{0,4})*)$/;

/** Rules equivalent to `git check-ref-format --allow-onelevel` (git-check-ref-format(1)). */
function isValidRefName(name: string): boolean {
  if (name === '' || name === '@') return name === '@';
  if (/[\s~^:?*[\\]/.test(name)) return false;
  if (name.includes('..') || name.includes('@{') || name.includes('//')) return false;
  if (name.startsWith('/') || name.endsWith('/') || name.endsWith('.')) return false;
  return name.split('/').every((part) => part !== '' && !part.startsWith('.') && !part.endsWith('.lock'));
}

export const RefInputSchema = z
  .string()
  .min(1, 'ref must not be empty')
  .max(255, 'ref is longer than 255 characters')
  .refine((v) => !CONTROL.test(v), 'ref contains control characters')
  .refine((v) => !v.startsWith('-'), 'ref must not start with "-"')
  .refine((v) => !v.includes('..'), 'ranges (a..b) are not accepted; pass two refs instead')
  .refine((v) => {
    const [, base = ''] = SUFFIX.exec(v) ?? [];
    return base === 'HEAD' || HEX_OID.test(base) || isValidRefName(base);
  }, 'not a valid ref name');

export const OidSchema = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/, 'not a full object ID');

export const UuidSchema = z.uuid();

const DURATION = /^([1-9][0-9]{0,4})(m|h|d|w)$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})?)?$/;
const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 } as const;
const MAX_DURATION_MS = 3650 * UNIT_MS.d;

/** Parses a duration (`7d`) or ISO-8601 date into an absolute time. Never passed to Git verbatim. */
export function parseWhen(value: string, now: Date = new Date()): Date | null {
  const d = DURATION.exec(value);
  if (d) {
    const ms = Number(d[1]) * UNIT_MS[d[2] as keyof typeof UNIT_MS];
    return ms > MAX_DURATION_MS ? null : new Date(now.getTime() - ms);
  }
  if (!ISO_DATE.test(value)) return null;
  const date = new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export const WhenSchema = z.string().transform((value, ctx) => {
  const date = parseWhen(value);
  if (!date) {
    ctx.addIssue({
      code: 'custom',
      message: `invalid time "${value}": use a duration like 30m, 12h, 7d, 2w (max 3650d) or an ISO date (YYYY-MM-DD)`,
    });
    return z.NEVER;
  }
  return date;
});

/** Strictly parsed integer within [min, max] (TECHNICAL_SPEC.md §9). */
export function intInRange(min: number, max: number) {
  return z
    .union([z.number(), z.string()])
    .transform((value, ctx) => {
      const text = String(value);
      if (!/^[0-9]+$/.test(text) || Number(text) < min || Number(text) > max) {
        ctx.addIssue({ code: 'custom', message: `expected an integer from ${min} to ${max}, got "${text}"` });
        return z.NEVER;
      }
      return Number(text);
    });
}

export const FormatSchema = z.enum(['terminal', 'json', 'markdown', 'claude']);
export type Format = z.infer<typeof FormatSchema>;
export const BranchSortSchema = z.enum(['recent', 'name', 'behind']);
export type BranchSort = z.infer<typeof BranchSortSchema>;

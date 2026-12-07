// Unit tests for external input validation (TECHNICAL_SPEC.md §9).
import { describe, expect, it } from 'vitest';
import { RefInputSchema, intInRange, parseWhen, WhenSchema } from '../../src/schemas/input.js';

function acceptsRef(value: string): boolean {
  return RefInputSchema.safeParse(value).success;
}

describe('RefInputSchema', () => {
  it.each([
    'main',
    'feature/branch-a',
    'release/v1.2',
    'refs/heads/main',
    'HEAD',
    'HEAD~3',
    'HEAD^2',
    'main~1',
    'café',
    '@',
    'a'.repeat(255),
  ])('accepts %j', (value) => {
    expect(acceptsRef(value)).toBe(true);
  });

  it('accepts a full object id and the four-character minimum', () => {
    expect(acceptsRef('a'.repeat(40))).toBe(true);
    expect(acceptsRef('a'.repeat(64))).toBe(true);
    expect(acceptsRef('abcd')).toBe(true);
  });

  it.each([
    '',
    '-main',
    '--help',
    'a b',
    'a\tb',
    'a\u0000b',
    'a\u007fb',
    'a..b',
    'main..other',
    'a:b',
    'a?b',
    'a*b',
    'a[b',
    'a\\b',
    'a//b',
    '/leading',
    'trailing/',
    'trailing.',
    '.hidden',
    'a.lock',
    'a@{1}',
    'a~b',
    'a^b',
    'a'.repeat(256),
  ])('rejects %j', (value) => {
    expect(acceptsRef(value)).toBe(false);
  });
});

describe('parseWhen', () => {
  const now = new Date('2024-06-15T12:00:00.000Z');

  it.each([
    ['30m', '2024-06-15T11:30:00.000Z'],
    ['12h', '2024-06-15T00:00:00.000Z'],
    ['7d', '2024-06-08T12:00:00.000Z'],
    ['2w', '2024-06-01T12:00:00.000Z'],
  ])('converts duration %s relative to now', (input, expected) => {
    expect(parseWhen(input, now)?.toISOString()).toBe(expected);
  });

  it('accepts exactly the maximum duration of 3650 days', () => {
    expect(parseWhen('3650d', now)?.getTime()).toBe(now.getTime() - 3650 * 86_400_000);
  });

  it('parses ISO dates to UTC', () => {
    expect(parseWhen('2024-01-02', now)?.toISOString()).toBe('2024-01-02T00:00:00.000Z');
    expect(parseWhen('2024-01-02T03:04:05Z', now)?.toISOString()).toBe('2024-01-02T03:04:05.000Z');
    expect(parseWhen('2024-01-02T03:04:05+05:30', now)?.toISOString()).toBe(
      '2024-01-01T21:34:05.000Z',
    );
  });

  it.each(['0d', '99999d', '1y', '', 'abc', '7 d', '2024-13-01', 'yesterday'])(
    'returns null for invalid input %j',
    (value) => {
      expect(parseWhen(value, now)).toBeNull();
    },
  );

  it('does not mutate the supplied clock', () => {
    const clock = new Date('2024-06-15T12:00:00.000Z');
    parseWhen('7d', clock);
    expect(clock.toISOString()).toBe('2024-06-15T12:00:00.000Z');
  });
});

describe('WhenSchema', () => {
  it('transforms a duration into a Date', () => {
    const parsed = WhenSchema.parse('7d');
    expect(parsed).toBeInstanceOf(Date);
  });

  it('rejects an invalid duration with a useful message', () => {
    const result = WhenSchema.safeParse('0d');
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toContain('invalid time');
    }
  });
});

describe('intInRange', () => {
  it('parses numeric strings and numbers inside the range', () => {
    expect(intInRange(0, 10).parse('3')).toBe(3);
    expect(intInRange(0, 10).parse(10)).toBe(10);
  });

  it.each(['-1', '11', '1.5', 'three', ''])('rejects %j', (value) => {
    expect(intInRange(0, 10).safeParse(value).success).toBe(false);
  });
});

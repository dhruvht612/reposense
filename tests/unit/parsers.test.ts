// Unit tests for the pure Git output parsers (TECHNICAL_SPEC.md §7.4). Fixtures mirror the NUL
// delimited formats emitted by Git 2.30+; no Git process is spawned.
import { describe, expect, it } from 'vitest';
import {
  mergeFileChanges,
  parseNameStatusZ,
  parseNumstatZ,
  parseStatusV2,
  parseTrack,
  syncFrom,
} from '../../src/git/parsers.js';

const OID = 'a'.repeat(40);

describe('parseStatusV2', () => {
  const output = [
    `# branch.oid ${OID}`,
    '# branch.head main',
    '# branch.upstream origin/main',
    '# branch.ab +2 -3',
    '1 .M N... 100644 100644 100644 1111111 2222222 src/modified.ts',
    '1 M. N... 100644 100644 100644 1111111 2222222 src/staged.ts',
    '2 R. N... 100644 100644 100644 1111111 2222222 R100 src/new-name.ts',
    'src/old-name.ts',
    'u UU N... 100644 100644 100644 100644 1111111 2222222 3333333 src/conflict.ts',
    '? notes/untracked.txt',
    '? src/with space.txt',
    '',
  ].join('\0');

  const parsed = parseStatusV2(output);

  it('reads branch headers', () => {
    expect(parsed.oid).toBe(OID);
    expect(parsed.branch).toBe('main');
    expect(parsed.upstream).toBe('origin/main');
    expect(parsed.ahead).toBe(2);
    expect(parsed.behind).toBe(3);
  });

  it('reads ordinary, renamed, unmerged and untracked entries', () => {
    expect(parsed.entries).toEqual([
      { kind: 'ordinary', xy: '.M', path: 'src/modified.ts' },
      { kind: 'ordinary', xy: 'M.', path: 'src/staged.ts' },
      {
        kind: 'renamed',
        xy: 'R.',
        path: 'src/new-name.ts',
        origPath: 'src/old-name.ts',
      },
      { kind: 'unmerged', xy: 'UU', path: 'src/conflict.ts' },
      { kind: 'untracked', xy: '??', path: 'notes/untracked.txt' },
      { kind: 'untracked', xy: '??', path: 'src/with space.txt' },
    ]);
  });

  it('maps initial and detached headers to null', () => {
    const result = parseStatusV2('# branch.oid (initial)\0# branch.head (detached)\0');
    expect(result.oid).toBeNull();
    expect(result.branch).toBeNull();
    expect(result.entries).toEqual([]);
  });

  it('ignores malformed records instead of throwing', () => {
    const result = parseStatusV2('garbage\0# branch.head main\0??\0');
    expect(result.branch).toBe('main');
    expect(result.entries).toEqual([]);
  });
});

describe('parseTrack', () => {
  it.each([
    ['gone', { gone: true, ahead: 0, behind: 0 }],
    ['ahead 2', { gone: false, ahead: 2, behind: 0 }],
    ['behind 3', { gone: false, ahead: 0, behind: 3 }],
    ['ahead 4, behind 5', { gone: false, ahead: 4, behind: 5 }],
    ['behind 5, ahead 4', { gone: false, ahead: 4, behind: 5 }],
    ['', { gone: false, ahead: 0, behind: 0 }],
  ])('interprets %j', (input, expected) => {
    expect(parseTrack(input)).toEqual(expected);
  });
});

describe('syncFrom', () => {
  it.each([
    [0, 0, true, 'synchronized'],
    [3, 0, true, 'ahead'],
    [0, 3, true, 'behind'],
    [2, 2, true, 'diverged'],
    [2, 2, false, 'unrelated'],
    [0, 0, false, 'unrelated'],
  ] as const)(
    'classifies (%i ahead, %i behind, related=%s) as %s',
    (ahead, behind, related, status) => {
      expect(syncFrom(ahead, behind, related)).toEqual({ ahead, behind, status });
    },
  );
});

describe('parseNumstatZ', () => {
  const output =
    '1\t2\tsrc/a.ts\0' +
    '-\t-\tassets/logo.png\0' +
    '3\t4\t\0src/old.ts\0src/new-name.ts\0' +
    'not-a-record\0' +
    '7\t0\tsrc/with space.ts\0';

  it('parses text, binary, renamed and space-containing paths', () => {
    expect(parseNumstatZ(output)).toEqual([
      { path: 'src/a.ts', insertions: 1, deletions: 2 },
      { path: 'assets/logo.png', insertions: null, deletions: null },
      { path: 'src/new-name.ts', previousPath: 'src/old.ts', insertions: 3, deletions: 4 },
      { path: 'src/with space.ts', insertions: 7, deletions: 0 },
    ]);
  });

  it('returns an empty array for empty output', () => {
    expect(parseNumstatZ('')).toEqual([]);
  });
});

describe('parseNameStatusZ', () => {
  const output =
    'M\0src/a.ts\0' +
    'A\0src/new.ts\0' +
    'D\0src/gone.ts\0' +
    'R100\0src/old.ts\0src/new-name.ts\0' +
    'C75\0src/base.ts\0src/copy.ts\0' +
    'T\0src/type.ts\0' +
    'U\0src/conflict.ts\0';

  it('maps status letters and rename/copy paths', () => {
    expect(parseNameStatusZ(output)).toEqual([
      { status: 'modified', path: 'src/a.ts' },
      { status: 'added', path: 'src/new.ts' },
      { status: 'deleted', path: 'src/gone.ts' },
      { status: 'renamed', path: 'src/new-name.ts', previousPath: 'src/old.ts' },
      { status: 'copied', path: 'src/copy.ts', previousPath: 'src/base.ts' },
      { status: 'type-changed', path: 'src/type.ts' },
      { status: 'unmerged', path: 'src/conflict.ts' },
    ]);
  });

  it('ignores unknown codes', () => {
    expect(parseNameStatusZ('Z\0nope\0M\0ok.ts\0')).toEqual([
      { status: 'modified', path: 'ok.ts' },
    ]);
  });
});

describe('mergeFileChanges', () => {
  const names = parseNameStatusZ(
    'M\0src/a.ts\0' +
      'D\0src/gone.ts\0' +
      'R100\0src/old.ts\0src/new-name.ts\0' +
      'A\0src/no-stats.ts\0',
  );
  const stats = parseNumstatZ(
    '1\t2\tsrc/a.ts\0' + '0\t9\tsrc/gone.ts\0' + '5\t0\tsrc/new-name.ts\0',
  );

  it('joins name-status with numstat and sorts by path', () => {
    expect(mergeFileChanges(names, stats)).toEqual([
      { path: 'src/a.ts', status: 'modified', insertions: 1, deletions: 2 },
      { path: 'src/gone.ts', status: 'deleted', insertions: 0, deletions: 9 },
      {
        path: 'src/new-name.ts',
        status: 'renamed',
        previousPath: 'src/old.ts',
        insertions: 5,
        deletions: 0,
      },
      { path: 'src/no-stats.ts', status: 'added', insertions: null, deletions: null },
    ]);
  });

  it('does not mutate its inputs', () => {
    const namesCopy = [...names];
    const statsCopy = [...stats];
    mergeFileChanges(names, stats);
    expect(names).toEqual(namesCopy);
    expect(stats).toEqual(statsCopy);
  });
});

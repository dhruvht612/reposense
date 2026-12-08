// @vitest-environment jsdom
// Dashboard page states (PRD §17: AC-056, UX-010). Each page is rendered against a mocked API with
// loading, error, empty and populated data. Fixtures are real CLI output from a one-commit
// repository (test-fixtures.json, paths replaced with /repo/demo).
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { BranchesPage } from './pages/Branches';
import { ChangesPage } from './pages/Changes';
import { HistoryPage } from './pages/History';
import { OverviewPage } from './pages/Overview';
import { SessionsPage } from './pages/Sessions';
import fixtures from './test-fixtures.json';

type Route = (path: string) => unknown;

const EMPTY: Route = (p) => {
  if (p.startsWith('/api/scan')) return { ...fixtures.scan, findings: [] };
  if (p.startsWith('/api/branches')) return { ...fixtures.branches, branches: [] };
  if (p.startsWith('/api/commits'))
    return { ...fixtures.history, history: { ...fixtures.history.history, commits: [], total: 0 } };
  if (p.startsWith('/api/changes'))
    return {
      head: fixtures.status.head,
      workingTree: fixtures.status.workingTree,
      baseComparison: null,
      operation: fixtures.status.operation,
    };
  if (p.startsWith('/api/sessions')) return { sessions: [], scans: [] };
  return {};
};

function mockFetch(mode: 'pending' | 'error' | Route): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      if (mode === 'pending') return new Promise<Response>(() => undefined);
      if (mode === 'error') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                code: 'E_NOT_A_REPO',
                message: 'not a Git repository',
                hint: 'pick another folder',
              },
            }),
            { status: 404 },
          ),
        );
      }
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.pathname + input.search
            : input.url;
      return Promise.resolve(new Response(JSON.stringify(mode(url)), { status: 200 }));
    }),
  );
}

const pages: Array<{ name: string; el: () => ReactElement; loading: RegExp; empty: RegExp }> = [
  {
    name: 'Overview',
    el: () => <OverviewPage repoId="r" refreshKey={0} />,
    loading: /Loading scan overview/,
    empty: /No findings/,
  },
  {
    name: 'Branches',
    el: () => <BranchesPage repoId="r" refreshKey={0} />,
    loading: /Loading branches/,
    empty: /No matching branches/,
  },
  {
    name: 'History',
    el: () => <HistoryPage repoId="r" refreshKey={0} />,
    loading: /Loading commit history/,
    empty: /No commits found/,
  },
  {
    name: 'Changes',
    el: () => <ChangesPage repoId="r" refreshKey={0} />,
    loading: /Loading working tree changes/,
    empty: /No base comparison/,
  },
  {
    name: 'Sessions',
    el: () => <SessionsPage repoId="r" refreshKey={0} />,
    loading: /Loading sessions and scans/,
    empty: /No sessions recorded/,
  },
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('dashboard pages (AC-056)', () => {
  for (const page of pages) {
    it(`AC-056: ${page.name} shows loading, error and empty states`, async () => {
      mockFetch('pending');
      const loading = render(page.el());
      expect(screen.getByText(page.loading)).toBeTruthy();
      loading.unmount();

      mockFetch('error');
      const failed = render(page.el());
      expect(await screen.findByText('not a Git repository')).toBeTruthy();
      expect(screen.getByText(/pick another folder/)).toBeTruthy();
      failed.unmount();

      mockFetch(EMPTY);
      render(page.el());
      expect(await screen.findByText(page.empty)).toBeTruthy();
    });
  }

  it('AC-056: status badges carry text labels, not colour alone', async () => {
    const branch = fixtures.branches.branches[0];
    mockFetch((p) =>
      p.startsWith('/api/branches')
        ? {
            ...fixtures.branches,
            branches: [
              {
                ...branch,
                name: 'topic',
                isCurrent: false,
                base: { ref: 'refs/heads/main', sync: { ahead: 2, behind: 1, status: 'diverged' } },
              },
            ],
          }
        : {},
    );
    render(<BranchesPage repoId="r" refreshKey={0} />);
    expect(await screen.findByText('Diverged')).toBeTruthy();
  });

  it('AC-056: at 375 px nothing forces horizontal page overflow (wide tables scroll inside their own container)', async () => {
    // jsdom has no layout engine, so this checks the markup: no element demands more than 375 px,
    // and every table sits inside an overflow-x container.
    mockFetch((p) =>
      p.startsWith('/api/scan')
        ? fixtures.scan
        : p.startsWith('/api/branches')
          ? fixtures.branches
          : p.startsWith('/api/commits')
            ? fixtures.history
            : EMPTY(p),
    );
    for (const page of pages) {
      const { container, unmount } = render(page.el());
      await screen.findAllByText(/./);
      for (const el of container.querySelectorAll<HTMLElement>('[class]')) {
        for (const m of el.className.toString().matchAll(/(?:^|\s)(?:min-)?w-\[(\d+)px\]/g)) {
          expect(Number(m[1]), `${page.name}: ${el.className}`).toBeLessThanOrEqual(375);
        }
      }
      for (const table of container.querySelectorAll('table')) {
        expect(
          table.closest('.overflow-x-auto, .overflow-auto'),
          `${page.name} table`,
        ).not.toBeNull();
      }
      unmount();
    }
  });
});

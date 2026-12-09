import { defineConfig } from 'vitest/config';

// Phase 1 test configuration (TESTING.md §3). Integration tests spawn real Git processes in
// temporary repositories, so the fork pool bounds parallelism and the timeouts allow for slow
// Windows process startup. Unit tests stay fast because they never spawn Git.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts', 'web/src/**/*.test.tsx'],
    // Git process spawn on cold Windows runners can take several seconds.
    testTimeout: 20_000,
    hookTimeout: 20_000,
    // Forks keep each test file's child processes isolated; cap workers to avoid spawning
    // dozens of Git processes simultaneously on CI.
    pool: 'forks',
    maxWorkers: 2,
    fileParallelism: true,
    restoreMocks: true,
    clearMocks: true,
    // AC-037 / NFR-009: CI runs `npm run test:coverage` and fails below 85 % line coverage here.
    // CLI subprocess tests are not instrumented, so these modules are covered by in-process tests.
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      thresholds: {
        'src/git/**': { lines: 85 },
        'src/analyzers/**': { lines: 85 },
        'src/core/**': { lines: 85 },
        'src/session/**': { lines: 85 },
      },
    },
  },
});

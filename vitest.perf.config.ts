import { defineConfig } from 'vitest/config';

// Performance budgets (TESTING.md §9, AC-033). Kept out of `npm test`: run with `npm run bench`.
// One worker, so timings are not distorted by other test files.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/bench/**/*.perf.ts'],
    pool: 'forks',
    maxWorkers: 1,
    fileParallelism: false,
  },
});

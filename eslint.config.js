// ESLint flat configuration (TECHNICAL_SPEC.md §2). The important part for Phase 1 is the
// no-restricted-imports boundary rules from ARCHITECTURE.md §3; the remaining rules are the
// typescript-eslint recommended baseline.
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/** Directories that make up the agent-independent core (ARCHITECTURE.md §3). */
const CORE_DIRS = [
  'core',
  'session',
  'analyzers',
  'git',
  'storage',
  'formatters',
  'config',
  'schemas',
];

/**
 * Relative import patterns that resolve into src/cli or src/integrations. The import string is
 * matched as written, so both bare-relative and multi-level-relative forms are listed.
 */
const CLI_PATTERNS = [
  'cli',
  'cli/**',
  '**/cli',
  '**/cli/**',
  '../cli',
  '../cli/**',
  '../../cli',
  '../../cli/**',
];
const INTEGRATIONS_PATTERNS = [
  'integrations',
  'integrations/**',
  '**/integrations',
  '**/integrations/**',
  '../integrations',
  '../integrations/**',
  '../../integrations',
  '../../integrations/**',
];

const boundaryRules = [
  {
    group: CLI_PATTERNS,
    message:
      'The core must not import src/cli; keep the core interface-independent (ARCHITECTURE.md §3).',
  },
  {
    group: INTEGRATIONS_PATTERNS,
    message:
      'The core must not import src/integrations; agent-specific code belongs behind a core interface.',
  },
];

const forbiddenProcess = {
  name: 'node:child_process',
  message: 'Only src/git/** may spawn processes; use the GitRunner (AGENTS.md §3).',
};
const forbiddenChildProcess = {
  name: 'child_process',
  message: 'Only src/git/** may spawn processes; use the GitRunner (AGENTS.md §3).',
};
const forbiddenExeca = {
  name: 'execa',
  message: 'Only src/git/** may import execa (ARCHITECTURE.md §3).',
};
const forbiddenSqlite = {
  name: 'node:sqlite',
  message: 'Only src/storage/** may import node:sqlite (ARCHITECTURE.md §3, ADR-0007).',
};

export default tseslint.config(
  { ignores: ['dist/**', 'coverage/**', 'node_modules/**', 'web/**', 'plugin/dist/**', 'plugin/web/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx,js,mjs,cjs}'],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  {
    files: ['**/*.ts'],
    rules: {
      // Git's machine-readable formats deliberately contain NUL and other control bytes.
      'no-control-regex': 'off',
      // Keep style nits from blocking work while modules are being brought online.
      'no-useless-escape': 'off',
      '@typescript-eslint/no-unused-vars': 'warn',
    },
  },
  // Default restrictions for all production source.
  {
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [forbiddenExeca, forbiddenSqlite, forbiddenProcess, forbiddenChildProcess] },
      ],
    },
  },
  // The core may not reach "up" into interfaces or agent integrations.
  {
    files: CORE_DIRS.map((dir) => `src/${dir}/**/*.ts`),
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [forbiddenExeca, forbiddenSqlite, forbiddenProcess, forbiddenChildProcess],
          patterns: boundaryRules,
        },
      ],
    },
  },
  // src/git is the only module allowed to import execa.
  {
    files: ['src/git/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [forbiddenSqlite, forbiddenProcess, forbiddenChildProcess],
          patterns: boundaryRules,
        },
      ],
    },
  },
  // src/storage is the only module allowed to import node:sqlite.
  {
    files: ['src/storage/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [forbiddenExeca, forbiddenProcess, forbiddenChildProcess],
          patterns: boundaryRules,
        },
      ],
    },
  },
  // Test fixtures may use execa/git directly (TESTING.md §5.1) and must reach src/integrations to
  // test it; the core-boundary patterns apply to production code only.
  {
    files: ['tests/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: [forbiddenSqlite] }],
    },
  },
);

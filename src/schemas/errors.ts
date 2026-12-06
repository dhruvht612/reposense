// Error catalog (TECHNICAL_SPEC.md §10). Shared by every layer, so it lives with the contracts.
export const ERROR_EXIT_CODES = {
  E_USAGE: 2,
  E_INVALID_INPUT: 2,
  E_REF_NOT_FOUND: 2,
  E_CONFIG_INVALID: 2,
  E_CWD_NOT_FOUND: 3,
  E_NOT_A_REPO: 3,
  E_BARE_REPO: 3,
  E_GIT_NOT_FOUND: 4,
  E_GIT_UNSUPPORTED: 4,
  E_STORAGE_UNAVAILABLE: 5,
  E_INSTALL_FAILED: 6,
  E_GIT_FAILED: 1,
  E_GIT_TIMEOUT: 1,
  E_DEADLINE: 1,
  E_GIT_FORBIDDEN: 1,
  E_INTERNAL: 1,
} as const;

export type ErrorCode = keyof typeof ERROR_EXIT_CODES;

export class RepoSenseError extends Error {
  readonly code: ErrorCode;
  readonly hint: string | undefined;
  readonly exitCode: number;

  constructor(code: ErrorCode, message: string, options: { hint?: string; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'RepoSenseError';
    this.code = code;
    this.hint = options.hint;
    this.exitCode = ERROR_EXIT_CODES[code];
  }
}

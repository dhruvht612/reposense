export { openRepository, scanRepository, getStatus, getBranches, compareRefs, getHistory, getSinceLastSession, getCommit, TOOL_VERSION } from './core/use-cases.js';
export type { RepoContext, OpenOptions, ScanOptions, HistoryOptions, SinceLastSessionOptions } from './core/use-cases.js';

export { createProgram, main } from './cli/index.js';
export { formatReport, formatTerminal, formatJson, formatMarkdown, formatClaude } from './formatters/index.js';
export type { FormatOptions } from './formatters/index.js';

export { RepoSenseError, ERROR_EXIT_CODES } from './schemas/errors.js';
export type { ErrorCode } from './schemas/errors.js';

export {
  SCHEMA_VERSION,
  ReportSchema,
  ScanReportSchema,
  StatusReportSchema,
  BranchesReportSchema,
  CompareReportSchema,
  HistoryReportSchema,
  SessionReportSchema,
  FindingSchema,
} from './schemas/report.js';
export type {
  Report,
  ScanReport,
  StatusReport,
  BranchesReport,
  CompareReport,
  HistoryReport,
  SessionReport,
  Finding,
  FindingCode,
  Severity,
} from './schemas/report.js';

export { UserConfigSchema, RepoConfigSchema, EffectiveConfigSchema } from './schemas/config.js';
export type { UserConfig, RepoConfig, EffectiveConfig } from './schemas/config.js';

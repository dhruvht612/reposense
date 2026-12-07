import type { Report } from '../schemas/report.js';

/** JSON format: one newline-terminated JSON document (TECHNICAL_SPEC.md 12.4). */
export function formatJson(report: Report): string {
  return `${JSON.stringify(report)}\n`;
}

export { formatTerminal } from './terminal.js';
export { formatJson } from './json.js';
export { formatMarkdown } from './markdown.js';
export { formatClaude } from './claude.js';

import type { Report } from '../schemas/report.js';
import type { Format } from '../schemas/input.js';
import { formatTerminal } from './terminal.js';
import { formatJson } from './json.js';
import { formatMarkdown } from './markdown.js';
import { formatClaude } from './claude.js';

export interface FormatOptions {
  claudeMaxChars?: number;
}

export function formatReport(report: Report, format: Format, options: FormatOptions = {}): string {
  switch (format) {
    case 'terminal': return formatTerminal(report);
    case 'json': return formatJson(report);
    case 'markdown': return formatMarkdown(report);
    case 'claude': return formatClaude(report, options.claudeMaxChars === undefined ? {} : { maxChars: options.claudeMaxChars });
  }
}

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

const ORDER: Record<LogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 };

export interface LogOptions {
  level?: LogLevel;
  debug?: boolean;
  verbose?: boolean;
  now?: () => number;
  write?: (line: string) => void;
}

export interface Logger {
  readonly level: LogLevel;
  error(message: string, meta?: LogMeta): void;
  warn(message: string, meta?: LogMeta): void;
  info(message: string, meta?: LogMeta): void;
  debug(message: string, meta?: LogMeta): void;
}

export interface LogMeta {
  component?: string;
  elapsedMs?: number;
}

export function createLogger(options: LogOptions = {}): Logger {
  const level: LogLevel = options.debug ? 'debug' : options.verbose ? 'info' : (options.level ?? 'error');
  const started = (options.now ?? Date.now)();
  const write = options.write ?? ((line: string) => {
    process.stderr.write(`${line}\n`);
  });

  const emit = (entryLevel: LogLevel, message: string, meta?: LogMeta) => {
    if (ORDER[entryLevel] > ORDER[level]) return;
    let line = `reposense: ${entryLevel}: ${message}`;
    if (level === 'debug') {
      const elapsedMs = meta?.elapsedMs ?? Math.max(0, (options.now ?? Date.now)() - started);
      const component = meta?.component ? ` ${meta.component}` : '';
      line += ` (+${elapsedMs}ms${component})`;
    }
    write(line);
  };

  return {
    level,
    error: (message, meta) => emit('error', message, meta),
    warn: (message, meta) => emit('warn', message, meta),
    info: (message, meta) => emit('info', message, meta),
    debug: (message, meta) => emit('debug', message, meta),
  };
}

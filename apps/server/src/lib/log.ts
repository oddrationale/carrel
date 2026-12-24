type Level = 'debug' | 'info' | 'warn' | 'error';
const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const min = order[(process.env.LOG_LEVEL as Level) ?? 'info'] ?? 20;
let role = 'carrel';

function emit(level: Level, msg: string, extra?: Record<string, unknown>) {
  if (order[level] < min) return;
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${role}] ${msg}${
    extra && Object.keys(extra).length ? ' ' + JSON.stringify(extra) : ''
  }`;
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
}

export const log = {
  setRole: (r: string) => {
    role = r;
  },
  debug: (m: string, e?: Record<string, unknown>) => emit('debug', m, e),
  info: (m: string, e?: Record<string, unknown>) => emit('info', m, e),
  warn: (m: string, e?: Record<string, unknown>) => emit('warn', m, e),
  error: (m: string, e?: Record<string, unknown>) => emit('error', m, e),
};

/**
 * What went wrong, for a warning that mustn't name anyone's files: the code or the kind of error, never its words,
 * which often hold a path or a title.
 */
export const errorKind = (e: unknown): string =>
  (e as { code?: string } | null)?.code ?? (e instanceof Error ? e.name : 'unknown');

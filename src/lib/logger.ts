const LEVELS = { debug: 0, info: 1, warn: 2, error: 3, silent: 4 } as const;
type Level = keyof typeof LEVELS;

const current: Level =
  (import.meta.env.VITE_LOG_LEVEL as Level) ??
  (import.meta.env.DEV ? "debug" : "warn");

function shouldLog(level: Level) {
  return LEVELS[level] >= LEVELS[current];
}

export const log = {
  debug: (tag: string, ...args: unknown[]) =>
    shouldLog("debug") && console.log(`[${tag}]`, ...args),
  info: (tag: string, ...args: unknown[]) =>
    shouldLog("info") && console.info(`[${tag}]`, ...args),
  warn: (tag: string, ...args: unknown[]) =>
    shouldLog("warn") && console.warn(`[${tag}]`, ...args),
  error: (tag: string, ...args: unknown[]) =>
    shouldLog("error") && console.error(`[${tag}]`, ...args),
};

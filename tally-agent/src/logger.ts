// Structured logging with redaction. Credentials must never reach a log line:
//   * values registered with addSecret() are removed wherever they appear;
//   * anything shaped like a device token, pairing code or bearer header is masked;
//   * object keys that name a credential have their value masked.

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogSink = (line: string, level: LogLevel) => void;

export interface Logger {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
  /** Registers an exact value that must never be written. */
  addSecret(value: string | null | undefined): void;
}

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEY = /token|authorization|pairing_?code|api_?key|secret|password|credential/i;
const PATTERNS: Array<[RegExp, string]> = [
  [/tally_agent_[0-9a-f]{6,}/gi, "tally_agent_[redacted]"],
  // Pairing codes: the current form, and the longer grouped form used before it.
  [/TALLY-(?:[0-9A-F]{12}|[0-9A-F]{5}(?:-[0-9A-F]{5}){1,3})/gi, "TALLY-[redacted]"],
  [/Bearer\s+[^\s"',}]+/gi, "Bearer [redacted]"],
];

export function redactText(text: string, secrets: Iterable<string> = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length >= 4) out = out.split(secret).join("[redacted]");
  }
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

export function redactValue(value: unknown, secrets: Iterable<string> = [], depth = 0): unknown {
  if (typeof value === "string") return redactText(value, secrets);
  if (value === null || typeof value !== "object") return value;
  if (depth > 6) return "[truncated]";
  if (value instanceof Error) {
    return { name: value.name, message: redactText(value.message, secrets), code: (value as { code?: unknown }).code };
  }
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactValue(item, secrets, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SECRET_KEY.test(key) && inner !== null && inner !== undefined && typeof inner !== "boolean"
      ? "[redacted]"
      : redactValue(inner, secrets, depth + 1);
  }
  return out;
}

export interface LoggerOptions {
  level?: LogLevel;
  sinks?: LogSink[];
  now?: () => Date;
}

/** The clock of this computer, for people reading the log: 2026-12-15 17:02:29.295 */
export function localTime(date: Date): string {
  const pad = (value: number, length = 2) => String(value).padStart(length, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

const consoleSink: LogSink = (line, level) => {
  if (level === "error" || level === "warn") console.error(line);
  else console.log(line);
};

export function createLogger(options: LoggerOptions = {}): Logger {
  const threshold = LEVELS[options.level ?? "info"];
  const sinks = options.sinks ?? [consoleSink];
  const now = options.now ?? (() => new Date());
  const secrets = new Set<string>();

  const write = (level: LogLevel, message: string, data?: unknown) => {
    if (LEVELS[level] < threshold) return;
    let line = `${localTime(now())} ${level.toUpperCase().padEnd(5)} ${redactText(message, secrets)}`;
    if (data !== undefined) {
      let encoded: string;
      try {
        encoded = JSON.stringify(redactValue(data, secrets));
      } catch {
        encoded = '"[unserializable]"';
      }
      line += ` ${encoded}`;
    }
    for (const sink of sinks) {
      try { sink(line, level); } catch { /* a broken sink must not break the agent */ }
    }
  };

  return {
    debug: (message, data) => write("debug", message, data),
    info: (message, data) => write("info", message, data),
    warn: (message, data) => write("warn", message, data),
    error: (message, data) => write("error", message, data),
    addSecret: (value) => { if (value) secrets.add(value); },
  };
}

/** A logger that discards everything (tests, library use). */
export function silentLogger(): Logger {
  return createLogger({ sinks: [] });
}

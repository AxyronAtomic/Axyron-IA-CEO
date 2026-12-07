import { randomUUID } from "node:crypto";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface LogContext {
  service?: string;
  tenantId?: string;
  correlationId?: string;
  requestId?: string;
  [key: string]: unknown;
}

export interface Logger {
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
  child(context: LogContext): Logger;
}

function safeError(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    return { name: err.name, message: err.message, stack: err.stack };
  }
  return { message: String(err) };
}

export function createLogger(options: { level: LogLevel; service: string; base?: LogContext }): Logger {
  const threshold = LEVEL_WEIGHT[options.level];
  const base = { service: options.service, ...(options.base ?? {}) };

  const emit = (level: LogLevel, message: string, context?: LogContext): void => {
    if (LEVEL_WEIGHT[level] < threshold) return;
    const merged = { ...base, ...(context ?? {}) };
    // Never log secrets by name; callers must not pass them. This is a last-line guard.
    const redacted: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(merged)) {
      if (/(password|secret|token|api[_-]?key|authorization|cookie)/i.test(k)) {
        redacted[k] = "[REDACTED]";
      } else if (k === "err" || k === "error") {
        redacted[k] = safeError(v);
      } else {
        redacted[k] = v;
      }
    }
    const entry = {
      ts: new Date().toISOString(),
      level,
      msg: message,
      ...redacted,
    };
    const line = JSON.stringify(entry);
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
  };

  const logger: Logger = {
    debug: (message, context) => emit("debug", message, context),
    info: (message, context) => emit("info", message, context),
    warn: (message, context) => emit("warn", message, context),
    error: (message, context) => emit("error", message, context),
    child(context: LogContext): Logger {
      return createLogger({ level: options.level, service: options.service, base: { ...base, ...context } });
    },
  };
  return logger;
}

export function newRequestId(): string {
  return randomUUID();
}

export function newCorrelationId(): string {
  return randomUUID();
}

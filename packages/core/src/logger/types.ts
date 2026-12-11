// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Logger types — LogEntry, Logger, Transport, support interfaces.
 */

import type { LogLevel, } from "../../../../src/db/enums-config";

/** Numeric level values — higher = more severe */
export const LogLevelNumeric: Record<LogLevel, number> = {
  trace: 5,
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  fatal: 50,
} as const;

// ── Log Entry ──────────────────────────────────────────────

/** */
export interface LogEntry {
  /** Numeric level: 5|10|20|30|40|50 */
  level: number;
  /** Unix epoch seconds */
  timestamp: number;
  /** Compact ISO with TZ: "20260704T143000.123+02:00" */
  time: string;
  /** Message — string or structured data */
  message: string | Record<string, unknown>;
  /** Module/component name */
  module?: string;
  /** Request ID for tracing */
  requestId?: string;
  /** User ID */
  userId?: string;
  /** Session ID */
  sessionId?: string;
  /** Error info — description or minified stack */
  error?: string;
  /** Additional structured data (post-censor) */
  meta?: Record<string, unknown>;
}

// ── Logger Interface ───────────────────────────────────────

/** */
export interface Logger {
  trace(message: string | Record<string, unknown>, meta?: Record<string, unknown>,): void;
  debug(message: string | Record<string, unknown>, meta?: Record<string, unknown>,): void;
  info(message: string | Record<string, unknown>, meta?: Record<string, unknown>,): void;
  warn(message: string | Record<string, unknown>, meta?: Record<string, unknown>,): void;
  error(message: string | Record<string, unknown>, error?: Error, meta?: Record<string, unknown>,): void;
  fatal(message: string | Record<string, unknown>, error?: Error, meta?: Record<string, unknown>,): void;

  /** Create child logger with inherited bindings; shares the parent's queue and transports */
  child(bindings: LoggerBindings,): Logger;

  /** Add a transport at runtime (for DB transport after DB init) */
  addTransport(transport: Transport,): void;
  /** Merge bindings at runtime (e.g. userId/sessionId for telemetry) */
  setBindings(partial: LoggerBindings,): void;

  /** Update the runtime level threshold for this logger and its children. */
  setLevel(level: LogLevel,): void;

  /** Flush pending entries (await before shutdown) */
  flush(): Promise<void>;
}

/** */
export interface LoggerBindings {
  module?: string;
  /** Name of a spawned child process (e.g. auto-started llama.cpp). */
  child?: string;
  requestId?: string;
  userId?: string;
  sessionId?: string;
  chatId?: string;
}

/** Optional per-entry overrides */
export interface LogOptions {
  skipCensor?: boolean;
}

// ── Transport Interface ────────────────────────────────────

/** */
export interface Transport {
  /** Label for debugging/logging */
  readonly name: string;

  /** Write a single log entry. Must not throw — catch errors internally. */
  write(entry: LogEntry,): Promise<void>;

  /** Flush any pending writes (for transports with internal buffering). */
  flush(): Promise<void>;
}

// ── Censor Engine Types ────────────────────────────────────

/** */
export interface CensorRule {
  /** Field name pattern (case-insensitive, glob-style: "api*") */
  field: string;
  /** Replacement value. Default: "[REDACTED]" */
  replacement?: string;
  /** Only censor if value matches this pattern */
  pattern?: RegExp;
}

// ── Size Limits ────────────────────────────────────────────

/** */
export interface SizeLimits {
  maxMessageBytes?: number;
  maxMetaBytes?: number;
  maxMetaDepth?: number;
  maxStackBytes?: number;
  maxMessageKeys?: number;
  maxMetaEntries?: number;
}

// ── Logger Config (extends schema) ─────────────────────────

/** */
export interface LoggerConfig {
  /** Runtime level threshold: "debug" | "info" | "warn" | "error" */
  level: LogLevel;
  /** JSONL output path. Unset = disabled. */
  jsonlPath?: string;
  /** Max JSONL file bytes before rotation. Default 100 MB. */
  jsonlMaxBytes?: number;
  /** Max rotated files to keep. Default 5. */
  jsonlMaxFiles?: number;
  /** Enable DB log transport. Default false. */
  dbEnabled?: boolean;
  /** PII censor toggle. Default true. */
  censorEnabled?: boolean;
  /** Extra PII field patterns (merged with defaults). */
  censorFields?: string[];
  /** Entry size limits. */
  limits?: SizeLimits;
  /** Max queue entries before dropping. Default 10_000. */
  queueMaxSize?: number;
  /** Human-readable stdout/stderr transport. Default true. Set false when the
   *  host owns the terminal (e.g. the TUI), where a console write lands
   *  between frames and corrupts the render. */
  console?: boolean;
}

// ── Factory ────────────────────────────────────────────────

/** */
export type LoggerFactory = (config?: Partial<LoggerConfig>,) => Logger;

export { LogLevel, } from "../../../../src/db/enums-config";

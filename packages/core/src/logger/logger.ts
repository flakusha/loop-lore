// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Logger class — core implementation.
 *
 * Flow per log() call:
 *   level filter → timestamp → censor → limits → enqueue
 */
import { formatTime, unixSec, } from "../utils/date";
import { censorMeta, fieldNamesToRules, } from "./censors";
import { levelFromConfig, shouldEmit, } from "./levels";
import { applyLimits, } from "./limits";
import { AsyncLogQueue, } from "./queue";
import { ConsoleTransport, } from "./transports/console";
import { FileTransport, } from "./transports/file";
import type {
  LogEntry,
  Logger,
  LoggerBindings,
  LoggerConfig,
  LogLevel,
  LogOptions,
  SizeLimits,
  Transport,
} from "./types";
import { LogLevelNumeric, } from "./types";

/** */
export class LoggerImpl implements Logger {
  private transports: Transport[];
  private readonly queue: AsyncLogQueue;
  private levelBox: { name: LogLevel; threshold: number };
  private bindings: LoggerBindings;
  private readonly consoleEnabled: boolean;
  private readonly censorEnabled: boolean;
  private readonly censorFields: string[];
  private readonly limits: Partial<SizeLimits>;

  /**
   * @param config
   * @param bindings
   * @param shared the parent's live transport list and queue — a child shares
   *   both, so its records reach the parent's transports and its flush.
   */
  constructor(
    config?: Partial<LoggerConfig>,
    bindings?: LoggerBindings,
    shared?: { transports: Transport[]; queue: AsyncLogQueue },
  ) {
    this.bindings = bindings ?? {};
    this.levelBox = { name: config?.level ?? "debug", threshold: levelFromConfig(config?.level ?? "debug",), };
    this.consoleEnabled = config?.console ?? true;
    this.censorEnabled = config?.censorEnabled ?? true;
    this.censorFields = config?.censorFields ?? [];

    // Normalize: config schema (LoggingConfig) passes size limits flattened at top level.
    // LoggerConfig nests them under `limits`. Support both.
    const limitsFromNested = config?.limits ?? {};
    const limitsFromFlat: Partial<SizeLimits> = {};
    if (config) {
      const c = config as {
        maxMessageBytes?: number;
        maxMetaBytes?: number;
        maxMetaDepth?: number;
        maxStackBytes?: number;
      };

      if (c.maxMessageBytes != null) { limitsFromFlat.maxMessageBytes = c.maxMessageBytes; }
      if (c.maxMetaBytes != null) { limitsFromFlat.maxMetaBytes = c.maxMetaBytes; }
      if (c.maxMetaDepth != null) { limitsFromFlat.maxMetaDepth = c.maxMetaDepth; }
      if (c.maxStackBytes != null) { limitsFromFlat.maxStackBytes = c.maxStackBytes; }
    }

    this.limits = { ...limitsFromNested, ...limitsFromFlat, };

    if (shared) {
      // A child writes into the parent's queue and transport list: one queue,
      // one timer, and every transport the parent owns (console, JSONL file,
      // DB) — including transports registered after the child was created.
      this.transports = shared.transports;
      this.queue = shared.queue;
    } else {
      this.transports = [];
      // Hosts that own the terminal (the TUI) opt out: a stdout write
      // lands between two frames and corrupts the render.
      if (this.consoleEnabled) { this.transports.push(new ConsoleTransport(),); }
      // Canonical machine-readable JSONL output when a path is configured.
      if (config?.jsonlPath) {
        this.transports.push(
          new FileTransport({
            path: config.jsonlPath,
            maxBytes: config.jsonlMaxBytes,
            maxFiles: config.jsonlMaxFiles,
          },),
        );
      }

      // Same array, single owner: the queue only reads it, `addTransport` only
      // mutates it — a defensive copy here would silently drop later transports.
      this.queue = new AsyncLogQueue(this.transports, {
        queueMaxSize: config?.queueMaxSize ?? 10_000,
      },);

      this.queue.start();
    }
  }

  /**
   * @param level
   * @param message
   * @param error
   * @param meta
   * @param options
   */
  private log(
    level: LogLevel,
    message: string | Record<string, unknown>,
    error?: Error,
    meta?: Record<string, unknown>,
    options?: LogOptions,
  ): void {
    const numericLevel = LogLevelNumeric[level];
    if (!shouldEmit(numericLevel, this.levelBox.threshold,)) { return; }

    // Censor structured messages: object messages carry key-value PII/secrets
    // (logger.info({ password })) and previously bypassed censoring entirely.
    // Free-text string messages pass through (no reliable content censoring).
    // null/undefined/primitives pass through — only real objects are censored
    // (applyLimits crashes on Object.keys(null), and there is nothing to censor).
    const isCensorable = typeof message === "object" && message !== null;
    const safeMessage: string | Record<string, unknown> = options?.skipCensor || !isCensorable
      ? (message as string | Record<string, unknown>)
      : censorMeta({ meta: message, extraRules: fieldNamesToRules(this.censorFields,), },) ?? message;

    // Build entry
    const entry: LogEntry = {
      level: numericLevel,
      timestamp: unixSec(),
      time: formatTime(),
      message: safeMessage,
      ...this.bindings,
    };

    // Attach error
    if (error) {
      entry.error = error.stack ?? error.message;
    }

    // Attach meta and censor
    if (meta && Object.keys(meta,).length > 0) {
      entry.meta = options?.skipCensor
        ? meta
        : censorMeta({ meta, extraRules: fieldNamesToRules(this.censorFields,), },);
    }

    // Apply size limits
    const limited = applyLimits(entry, this.limits,);

    // Enqueue for async dispatch
    this.queue.enqueue(limited,);
  }

  /**
   * @param message
   * @param meta
   */
  trace(message: string | Record<string, unknown>, meta?: Record<string, unknown>,): void {
    this.log("trace", message, undefined, meta,);
  }

  /**
   * @param message
   * @param meta
   */
  debug(message: string | Record<string, unknown>, meta?: Record<string, unknown>,): void {
    this.log("debug", message, undefined, meta,);
  }

  /**
   * @param message
   * @param meta
   */
  info(message: string | Record<string, unknown>, meta?: Record<string, unknown>,): void {
    this.log("info", message, undefined, meta,);
  }

  /**
   * @param message
   * @param meta
   */
  warn(message: string | Record<string, unknown>, meta?: Record<string, unknown>,): void {
    this.log("warn", message, undefined, meta,);
  }

  /**
   * @param message
   * @param error
   * @param meta
   */
  error(message: string | Record<string, unknown>, error?: Error, meta?: Record<string, unknown>,): void {
    this.log("error", message, error, meta,);
  }

  /**
   * @param message
   * @param error
   * @param meta
   */
  fatal(message: string | Record<string, unknown>, error?: Error, meta?: Record<string, unknown>,): void {
    this.log("fatal", message, error, meta,);
  }

  /**
   * @param bindings
   * @returns a logger carrying these bindings merged over the parent's and
   *   sharing the parent's queue and transports
   */
  child(bindings: LoggerBindings,): Logger {
    const child = new LoggerImpl(
      {
        level: this.levelBox.name,
        console: this.consoleEnabled,
        censorEnabled: this.censorEnabled,
        censorFields: this.censorFields,
        limits: this.limits,
      },
      { ...this.bindings, ...bindings, },
      { transports: this.transports, queue: this.queue, },
    );

    child.levelBox = this.levelBox;
    return child;
  }

  /**
   * @param transport
   */
  addTransport(transport: Transport,): void {
    this.transports.push(transport,);
  }

  /**
   * @param partial
   */
  setBindings(partial: LoggerBindings,): void {
    this.bindings = { ...this.bindings, ...partial, };
  }

  /**
   * @param level
   */
  setLevel(level: LogLevel,): void {
    this.levelBox.name = level;
    this.levelBox.threshold = levelFromConfig(level,);
  }
  /** */
  /**
   * @throws {Error}
   * @returns {Promise<void>}
   */
  async flush(): Promise<void> {
    await this.queue.flush();
    const results = await Promise.allSettled(
      Array.from(this.transports, (t,) => t.flush(),),
    );

    for (const r of results) {
      if (r.status === "rejected") { throw r.reason; }
    }
  }
}

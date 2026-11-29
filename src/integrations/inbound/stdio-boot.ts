// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared boot seam for the stdio integration servers: a rejected entrypoint
 * is logged at error level and the process is exited with code 1, so a
 * failed boot never leaves a half-open server holding stdin.
 */

import { getChildLogger, } from "../../logger";

/**
 * Upper bound on the pre-exit log flush wait, so a stuck flush cannot defer
 * the exit forever.
 */
export const FLUSH_TIMEOUT_MS = 2_000;

/** Options for {@link runStdioEntrypoint}. */
export interface StdioEntrypointOptions {
  /** Module tag used for the structured error record. */
  module: string;
  /** Exit seam for tests; defaults to `process.exit`. */
  exit?: (code: number,) => void;
  /** Flush wait bound in ms; defaults to {@link FLUSH_TIMEOUT_MS}. */
  flushTimeoutMs?: number;
}

/**
 * Run a stdio server entrypoint: a rejected boot is logged at error level and
 * the process is exited with code 1 after a best-effort logger flush with a
 * bounded wait. The returned promise never rejects.
 */
export function runStdioEntrypoint(entry: Promise<void>, opts: StdioEntrypointOptions,): Promise<void> {
  return entry.catch(async (error: unknown,) => {
    const detail = error instanceof Error ? error.message : String(error,);
    const logger = getChildLogger(opts.module,);
    if (logger) {
      logger.error("stdio server failed to boot", error instanceof Error ? error : undefined, {
        module: opts.module,
      },);

      let timer: NodeJS.Timeout | undefined;
      try {
        const flushTimeout = Promise.withResolvers<void>();
        timer = setTimeout(flushTimeout.resolve, opts.flushTimeoutMs ?? FLUSH_TIMEOUT_MS,);
        await Promise.race([logger.flush(), flushTimeout.promise,],);
      } catch {
        // A flush failure must not prevent the exit.
      } finally {
        clearTimeout(timer,);
      }
    } else {
      process.stderr.write(`[${opts.module}] stdio server failed to boot: ${detail}\n`,);
    }

    const exit = opts.exit ?? ((code: number,) => process.exit(code,));
    exit(1,);
  },);
}

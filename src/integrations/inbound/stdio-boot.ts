// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared boot seam for the stdio integration servers: a rejected entrypoint
 * is logged at error level and the process is exited with code 1, so a
 * failed boot never leaves a half-open server holding stdin.
 */

import { getChildLogger, } from "../../logger";

/** Options for {@link runStdioEntrypoint}. */
export interface StdioEntrypointOptions {
  /** Module tag used for the structured error record. */
  module: string;
  /** Exit seam for tests; defaults to `process.exit`. */
  exit?: (code: number,) => void;
}

/**
 * Run a stdio server entrypoint: a rejected boot is logged at error level and
 * the process is exited with code 1 (after a best-effort logger flush). The
 * returned promise never rejects.
 */
export function runStdioEntrypoint(entry: Promise<void>, opts: StdioEntrypointOptions,): Promise<void> {
  return entry.catch(async (error: unknown,) => {
    const detail = error instanceof Error ? error.message : String(error,);
    const logger = getChildLogger(opts.module,);
    if (logger) {
      logger.error("stdio server failed to boot", error instanceof Error ? error : undefined, {
        module: opts.module,
      },);

      try {
        await logger.flush();
      } catch {
        // A flush failure must not prevent the exit.
      }
    } else {
      process.stderr.write(`[${opts.module}] stdio server failed to boot: ${detail}\n`,);
    }

    const exit = opts.exit ?? ((code: number,) => process.exit(code,));
    exit(1,);
  },);
}

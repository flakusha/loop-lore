// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared boot seam for the stdio integration servers: a rejected entrypoint
 * is logged at error level and marks a non-zero exit code so a server that
 * fails to boot never exits 0 silently.
 */

import { getChildLogger, } from "../../logger";

/**
 * Run a stdio server entrypoint, logging a rejected boot at error level and
 * marking exit code 1 so a failed boot never exits 0 silently. The returned
 * promise never rejects.
 */
export function runStdioEntrypoint(entry: Promise<void>, module: string,): Promise<void> {
  return entry.catch((error: unknown,) => {
    const detail = error instanceof Error ? error.message : String(error,);
    const logger = getChildLogger(module,);
    if (logger) {
      logger.error("stdio server failed to boot", error instanceof Error ? error : undefined, { module, },);
    } else {
      process.stderr.write(`[${module}] stdio server failed to boot: ${detail}\n`,);
    }

    process.exitCode = 1;
  },);
}

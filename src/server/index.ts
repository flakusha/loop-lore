// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// --instance must apply before any config module freezes DATA_DIR at import.
// No-op unless the flag is present, so library/test imports are unaffected.
import "../config/instance-flag";
// --feature must apply before any config module reads FEATURES_PROFILE.
import "../config/feature-flag";
import { object, option, optional, runScript, string, } from "../cli/parser";
import { FirstBootContentionError, } from "../config/load";
import { portConflictMessage, } from "./port-conflict";
import { start, } from "./start";
export { createRequestHandler, handleApiRequest, } from "./handler";
export type { HandleApiRequestOpts, } from "./handler";
export { start, } from "./start";

/**
 * Exit code when first-boot contention is unrecoverable: this boot lost the
 * promotion claim and the winner's config.local.yaml never became readable
 * within the retry budget.
 * Contract: 75 → supervised restart expected (re-run adopts the winner's
 * file); 0 → clean shutdown; 1 → crash.
 */
export const FIRST_BOOT_RETRY_EXIT = 75;

/**
 * Map a startup failure to its process exit code: contention restarts
 * under a supervisor, everything else keeps the crash path.
 * @param error - Rejection from start().
 * @returns FIRST_BOOT_RETRY_EXIT for contention, 1 otherwise.
 */
export function startupExitCode(error: unknown,): number {
  if (error instanceof FirstBootContentionError) { return FIRST_BOOT_RETRY_EXIT; }
  return 1;
}

const isMainModule = typeof Bun !== "undefined" && (Bun as { main?: string }).main === import.meta.path;
if (isMainModule) {
  // `--instance` / `--feature` are peeked at import time above, before config
  // freezes. Declare them here so Optique accepts them in any order; their
  // values are still applied by those modules, not by this grammar.
  const parser = object({
    instance: optional(option("--instance", string(),),),
    feature: optional(option("--feature", string(),),),
  },);

  runScript(parser, {
    programName: "server",
    brief: "Start the Loop Lore server (bun run start / bun run dev).",
    description: "--instance <name> selects the state dir (env: LOOP_LORE_INSTANCE); " +
      "--feature <profile> selects the capability profile (env: FEATURES_PROFILE). " +
      "Both are applied before config loads.",
    help: "option",
  },);

  start().catch((error: unknown,) => {
    const conflict = portConflictMessage(error,);
    if (conflict !== null) {
      process.stderr.write(`${conflict}\n`,);
    } else {
      process.stderr.write(`[server] startup failed: ${String(error,)}\n`,);
    }

    process.exit(startupExitCode(error,),);
  },);
}

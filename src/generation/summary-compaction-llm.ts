// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * LLM-backed summarizer for context compaction folds.
 *
 * Split out of summary-checkpoint.ts so the checkpoint module stays under
 * its size allowance. The compaction fold runs through the aux pipeline
 * with a model role chosen by config, and degrades to the extractive
 * fallback whenever no provider answers.
 */
import type { Kysely, } from "kysely";
import { callAux, } from "../aux-pipeline/runner";
import type { Config, } from "../config/schema";
import { ModelRole, } from "../db/enums-core";
import type { DB, } from "../db/schema";
import { extractiveSummarize, type Summarizer, } from "./context-compactor";

/** Summary instructions for the LLM compaction fold. */
const COMPACTION_SYSTEM_PROMPT = [
  "Summarize the conversation for a role-playing chat so the story can continue.",
  "Keep character names, places, promises, revealed secrets and unresolved plot threads.",
  "Write one concise paragraph (max 200 words); do not invent events.",
].join(" ",);

/**
 * LLM-backed summarizer that degrades to the extractive fallback.
 * @param config - application config (model role selection)
 * @param db - Kysely handle for role resolution
 * @returns a Summarizer safe to hand to ContextCompactor
 */
export function llmSummarizer(config: Config, db: Kysely<DB>,): Summarizer {
  // Partial configs (tests, early boot) may lack the prompt section: an
  // absent section falls back to the aux role instead of throwing here,
  // which would abort the whole generation before tracking starts.
  const role = config.prompt?.compactionModelRole === "general" ? ModelRole.Main : ModelRole.Auxiliary;
  return async (segments,) => {
    try {
      const result = await callAux("context-compaction", config, db, [
        { role: "system", content: COMPACTION_SYSTEM_PROMPT, },
        { role: "user", content: segments.join("\n",), },
      ], { role, },);

      // callAux returns null on any failure: keep the no-network fallback so a
      // missing provider never fails the generation path.
      return result?.content || extractiveSummarize(segments,);
    } catch {
      return extractiveSummarize(segments,);
    }
  };
}

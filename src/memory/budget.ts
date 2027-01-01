// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Memory token budget management.
 *
 * Enforces a configurable token limit for memories injected into prompts.
 * Drops low-confidence memories first; pinned memories are never dropped.
 */
import type { Kysely, } from "kysely";
import { estimateTokens, } from "../chat/token-utils";
import { PROMPT_DEFAULTS, } from "../config/sections/prompt";
import type { DB, } from "../db";
import { effectiveImportance, } from "./emotion-impact";
import type { MemoryBudgetConfig, MemoryEmotionImpact, } from "./types";

/**
 * Select memories within a token budget.
 * Returns memories sorted by importance, filtered to fit the budget.
 * @param memories
 * @param config
 * @returns the subset that fits the token budget
 */
export function selectWithinBudget<
  T extends {
    content: string;
    confidence: number;
    importance: number;
    pinned?: boolean;
    emotionImpact?: MemoryEmotionImpact | null;
  },
>(
  memories: T[],
  config: Partial<MemoryBudgetConfig> = {},
): T[] {
  // Default budget comes from the prompt config defaults, not a baked-in cap.
  const { maxTokens = PROMPT_DEFAULTS.memoryTokenBudget, respectPins = true, } = config;

  // Separate pinned and unpinned
  const pinned: T[] = [];
  const unpinned: T[] = [];
  for (const m of memories) {
    if (respectPins && m.pinned) { pinned.push(m,); }
    else { unpinned.push(m,); }
  }

  // Sort unpinned by emotion-weighted importance desc, then confidence desc.
  // A sustained emotional charge (TASK-memory-emotion-impact) lifts a memory
  // above equal-importance peers; impact-free memories sort exactly as before.
  unpinned.sort((a, b,) => {
    const ea = effectiveImportance(a,);
    const eb = effectiveImportance(b,);
    if (eb !== ea) { return eb - ea; }
    return b.confidence - a.confidence;
  },);

  // Calculate budget consumed by pinned memories
  let pinnedTokens = 0;
  for (const m of pinned) { pinnedTokens += estimateTokens(m.content,); }
  const remaining = maxTokens - pinnedTokens;

  if (remaining <= 0) {
    return pinned;
  }

  // Greedily add unpinned memories until budget exhausted
  const selected: T[] = [...pinned,];
  let usedTokens = 0;

  for (const memory of unpinned) {
    const memTokens = estimateTokens(memory.content,);
    if (usedTokens + memTokens <= remaining) {
      selected.push(memory,);
      usedTokens += memTokens;
    }
  }

  return selected;
}

/**
 * Query memories for an actor, respecting token budget.
 * Applies importance/confidence filtering and budget enforcement.
 * @param db
 * @param actorId
 * @param config
 * @returns the actor's memories that fit the budget
 */
export async function getMemoriesWithinBudget(
  db: Kysely<DB>,
  actorId: string,
  config: Partial<MemoryBudgetConfig> = {},
): Promise<{ content: string; memory_type: string; importance: number; confidence: number; pinned: boolean }[]> {
  const { maxTokens = PROMPT_DEFAULTS.memoryTokenBudget, minConfidence = 0.3, respectPins = true, } = config;

  // Confidence filter is pushed into SQL: the rows carry full `content`
  // text, so fetching every memory of the actor only to drop most of them
  // in JS is a pure transfer cost. Pinned memories bypass the filter — the
  // same bypass the previous JS loop applied.
  const filtered = await db
    .selectFrom("actor_memories",)
    .select(["content", "memory_type", "importance", "confidence", "pinned",],)
    .where("actor_id", "=", actorId,)
    .where((eb,) => eb.or([eb("pinned", "=", "pinned",), eb("confidence", ">=", minConfidence,),],))
    .orderBy("importance", "desc",)
    .execute();

  // Apply budget (pinned memories are never dropped — see selectWithinBudget)
  return selectWithinBudget(
    Array.from(filtered, (m,) => ({ ...m, pinned: m.pinned === "pinned", }),),
    { maxTokens, respectPins, },
  );
}

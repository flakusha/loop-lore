// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Memory context-relevance check.
 */
import type { MemoryEntry, } from "../types";
import type { InjectionContext, } from "./types";

/**
 * Check if a memory is contextually relevant to the current conversation.
 * Uses keyword overlap as a simple relevance signal.
 * @param memory
 * @param ctx
 * @returns {boolean}
 */
export function isContextRelevant(
  memory: MemoryEntry,
  ctx: InjectionContext,
): boolean {
  if (ctx.currentKeywords.length === 0 || memory.keywords.length === 0) {
    return false;
  }

  let overlap = 0;

  for (const keyword of ctx.currentKeywords) {
    const keywordLower = keyword.toLowerCase();
    for (const memoryKeyword of memory.keywords) {
      if (memoryKeyword.toLowerCase() === keywordLower) {
        overlap++;
        break;
      }
    }
  }

  // Relevant if at least 2 keywords overlap, or 20% of memory keywords match
  return overlap >= 2 || (memory.keywords.length > 0 && overlap / memory.keywords.length >= 0.2);
}

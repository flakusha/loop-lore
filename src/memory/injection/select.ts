// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Batch memory selection for injection.
 */
import { effectiveImportance, } from "../emotion-impact";
import type { MemoryEntry, } from "../types";
import { shouldInjectMemory, } from "./decide";
import {
  DEFAULT_COMFORT,
  type InjectionContext,
  type MemoryComfort,
  type MemoryInjectionConfig,
} from "./types";

/**
 * Evaluate a batch of memories for injection, respecting maxPerMessage.
 * @param memories - Candidate memories (should already be provision-filtered)
 * @param config - Injection configuration
 * @param ctx - Current injection context
 * @param comfort - Character comfort settings
 * @param injectionHistory - Map of memoryId → last turn injected
 * @returns Memories to inject, sorted by emotion-weighted importance descending
 */
export function selectMemoriesForInjection(
  memories: MemoryEntry[],
  config: MemoryInjectionConfig,
  ctx: InjectionContext,
  comfort: MemoryComfort = DEFAULT_COMFORT,
  injectionHistory: ReadonlyMap<string, number> = new Map<string, number>(),
): { selected: MemoryEntry[]; rejected: { memory: MemoryEntry; reason: string; probability: number }[] } {
  const selected: MemoryEntry[] = [];
  const rejected: { memory: MemoryEntry; reason: string; probability: number }[] = [];

  // Sort by emotion-weighted importance descending — most important first.
  // Sustained emotional charges (TASK-memory-emotion-impact) lift equal-
  // importance memories; impact-free entries order exactly by importance.
  const sorted = [...memories,].sort((a, b,) => effectiveImportance(b,) - effectiveImportance(a,));
  const decisionCtxByOwner = new Map<string, InjectionContext>();

  for (const memory of sorted) {
    if (selected.length >= config.maxPerMessage) {
      rejected.push({
        memory,
        reason: `max_per_message:${config.maxPerMessage}`,
        probability: 0,
      },);

      continue;
    }

    const lastTurn = injectionHistory.get(memory.id,) ?? -1;
    let decisionCtx = ctx;
    let decisionComfort = comfort;
    const ownerId = memory.actorId;
    if (ownerId) {
      const inputs = ctx.ownerInputs?.get(ownerId,);
      if (inputs) {
        decisionCtx = decisionCtxByOwner.get(ownerId,) ??
          { ...ctx, averageIntimacy: inputs.averageIntimacy, moodModifier: inputs.moodModifier, };

        decisionCtxByOwner.set(ownerId, decisionCtx,);
        decisionComfort = inputs.comfort;
      }
    }

    const decision = shouldInjectMemory(memory, config, decisionCtx, decisionComfort, lastTurn,);

    if (decision.inject) {
      selected.push(memory,);
    } else {
      rejected.push({
        memory,
        reason: decision.reason,
        probability: decision.probability,
      },);
    }
  }

  return { selected, rejected, };
}

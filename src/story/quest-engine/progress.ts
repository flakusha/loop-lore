// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 255
/**
 * Quest Engine Service — Progress Dispatchers
 *
 * Event-based progress calculation, milestone detection, reward
 * distribution, and the public processEvent / advanceProgress paths.
 */
import { selectActiveQuests, } from "../shared/story-utils";
import type { WorldEvent, } from "../types";
import { checkQuestsEnabled, } from "./gate";
import { applyProgress, calculateProgress, } from "./progress-steps";
import type { QuestProgressEntry, QuestState, } from "./types";

/**
 * Get completion percentage for a quest
 * @param state
 * @param questId
 * @throws {Error}
 * @returns {Promise<{ progress: number; target: number; percentage: number; }>}
 */
export async function getCompletion(
  state: QuestState,
  questId: string,
): Promise<{ progress: number; target: number; percentage: number }> {
  const quest = await state.db
    .selectFrom("quests",)
    .select(["progress", "target",],)
    .where("id", "=", questId,)
    .executeTakeFirst();

  if (!quest) { throw new Error(`Quest ${questId} not found`,); }

  return {
    progress: quest.progress,
    target: quest.target,
    percentage: quest.target > 0 ? Math.round((quest.progress / quest.target) * 100,) : 0,
  };
}

/**
 * Process a world event and update matching quest progress.
 * Returns all quests that had their progress changed.
 * @param state
 * @param worldId
 * @param chatId
 * @param events
 * @returns {Promise<QuestProgressEntry[]>}
 */
export async function processEvent(
  state: QuestState,
  worldId: string,
  chatId: string,
  events: WorldEvent[],
): Promise<QuestProgressEntry[]> {
  const gate = await checkQuestsEnabled(state.db, worldId,);
  if (!gate.allowed) { return []; }

  const activeQuests = await selectActiveQuests(state.db, worldId,);

  const results: QuestProgressEntry[] = [];

  for (const quest of activeQuests) {
    for (const event of events) {
      const delta = calculateProgress(quest, event,);
      if (delta > 0) {
        results.push(await applyProgress(state, quest, chatId, delta,),);
      }
    }
  }

  return results;
}

/**
 * Manually update quest progress for a specific chat.
 * @param state
 * @param questId
 * @param chatId
 * @param delta
 * @param sourceMessageId
 * @throws {Error}
 * @returns {Promise<QuestProgressEntry>}
 */
export async function advanceProgress(
  state: QuestState,
  questId: string,
  chatId: string,
  delta: number,
  sourceMessageId?: string,
): Promise<QuestProgressEntry> {
  const quest = await state.db.selectFrom("quests",).selectAll().where("id", "=", questId,).executeTakeFirst();

  if (!quest) { throw new Error(`Quest ${questId} not found`,); }

  return applyProgress(state, quest, chatId, delta, sourceMessageId,);
}

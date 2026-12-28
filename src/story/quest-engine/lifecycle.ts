// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Quest Engine Service — Lifecycle Dispatchers
 *
 * Quest creation, status transitions (fail/abandon), and time-based
 * deadline checks.
 */
import { randomUUID, } from "node:crypto";
import { QuestCategory, QuestProgressStatus, QuestStatus, QuestType, } from "../../db/enums";
import { questStatusMachine, } from "../../db/enums-story/quests";
import { withTransaction, } from "../../db/transaction";
import { emitMemoryEvent, MEMORY_EVENT_QUEST_OPENED, } from "../../memory/events";
import { jsonParseOr, } from "../../utils";
import { serializeOrThrow, transitionQuestStatus, } from "../shared/story-utils";
import type { QuestConfig, QuestReward, } from "../types";
import type { QuestState, } from "./types";

/** Thrown when a quest is missing or in a status that cannot be accepted. */
export class QuestStateError extends Error {
  /**
   * @param message - static domain message safe for the client
   * @param code - `not_found` or `invalid_state`
   */
  constructor(message: string, readonly code: "not_found" | "invalid_state",) {
    super(message,);
    this.name = "QuestStateError";
  }
}

/** Thrown when an offered quest's prerequisites are not all completed in the same world. */
export class QuestPrerequisitesError extends Error {
  /**
   * @param questId
   * @param missing
   */
  constructor(questId: string, missing: string[],) {
    super(`Quest ${questId} requires completed prerequisites: ${missing.join(", ",)}`,);
    this.name = "QuestPrerequisitesError";
  }
}

/**
 * Create a new quest
 * @param state
 * @param params
 * @param params.worldId
 * @param params.creatorId
 * @param params.name
 * @param params.description
 * @param params.type
 * @param params.category
 * @param params.config
 * @param params.target
 * @param params.priority
 * @param params.deadline
 * @param params.rewards
 * @param params.narrativeHooks
 * @param params.giverActorId - actor offering the quest; set (and not self-assigned) creates it `offered`
 * @param params.assigneeActorId - actor the quest is offered to
 * @returns {Promise<string>}
 */
export async function createQuest(
  state: QuestState,
  params: {
    worldId: string;
    creatorId: string;
    name: string;
    description: string | null;
    type: QuestType;
    category?: QuestCategory;
    config: QuestConfig;
    target: number;
    priority?: number;
    deadline?: string;
    rewards?: QuestReward;
    narrativeHooks?: { progress: number; narrative: string }[];
    giverActorId?: string;
    assigneeActorId?: string;
  },
): Promise<string> {
  const id = randomUUID();
  // Offered only when someone else gives it: a self-assigned quest (no giver,
  // or giver === assignee) starts active, preserving pre-offer behaviour.
  const selfAssigned = !params.giverActorId || params.giverActorId === params.assigneeActorId;
  const initialStatus = selfAssigned ? questStatusMachine.def.initial : QuestStatus.Offered;
  await state.db
    .insertInto("quests",)
    .values({
      id,
      world_id: params.worldId,
      creator_id: params.creatorId,
      name: params.name,
      description: params.description,
      type: params.type,
      category: params.category ?? QuestCategory.Side,
      status: initialStatus,
      giver_actor_id: params.giverActorId ?? null,
      assignee_actor_id: params.assigneeActorId ?? null,
      priority: params.priority ?? 0,
      config: serializeOrThrow(params.config, "config",),
      progress: 0,
      target: params.target,
      start_time: new Date().toISOString(),
      deadline: params.deadline ?? null,
      rewards: serializeOrThrow(params.rewards ?? {}, "rewards",),
      narrative_hooks: serializeOrThrow(params.narrativeHooks ?? [], "narrative_hooks",),
    },)
    .execute();

  // Memory event (AC5): a created quest opens on the memory event stream
  // — fire-and-forget (emitMemoryEvent swallows failures).
  emitMemoryEvent(state.db, MEMORY_EVENT_QUEST_OPENED, {
    questId: id,
    worldId: params.worldId,
    name: params.name,
  },);

  return id;
}

/**
 * Accept an offered quest, binding the assignee when given. Single-shot CAS
 * on `status = offered`: a concurrent/second accept updates zero rows and,
 * when the quest is already active, returns false (idempotent) instead of
 * throwing. Progress rows (rare before acceptance) revive to active.
 * @param state
 * @param questId
 * @param assigneeActorId
 * @returns true when this call transitioned offered -> active
 * @throws {Error} When the quest does not exist or is not acceptable
 */
export async function acceptQuest(
  state: QuestState,
  questId: string,
  assigneeActorId?: string,
): Promise<boolean> {
  const row = await state.db.selectFrom("quests",).select("status",).where("id", "=", questId,).executeTakeFirst();
  if (!row) { throw new QuestStateError(`Quest ${questId} not found`, "not_found",); }
  if (row.status === QuestStatus.Active) { return false; }
  if (row.status !== QuestStatus.Offered) {
    throw new QuestStateError(`Quest ${questId} is ${row.status}, cannot accept`, "invalid_state",);
  }

  return withTransaction(state.db, async (trx,) => {
    const quest = await trx
      .selectFrom("quests",)
      .select(["world_id", "config",],)
      .where("id", "=", questId,)
      .executeTakeFirst();

    if (!quest) { return false; }

    const prereqs = (jsonParseOr(quest.config, {},) as QuestConfig).prerequisites ?? [];
    if (prereqs.length > 0) {
      const unique = [...new Set(prereqs,),];
      const completed = await trx
        .selectFrom("quests",)
        .select("id",)
        .where("id", "in", unique,)
        .where("world_id", "=", quest.world_id,)
        .where("status", "=", QuestStatus.Completed,)
        .execute();

      if (completed.length !== unique.length) {
        const done = new Set(completed.map((r,) => r.id),);
        throw new QuestPrerequisitesError(questId, unique.filter((id,) => !done.has(id,)),);
      }
    }

    const updated = await trx
      .updateTable("quests",)
      .set({ status: QuestStatus.Active, ...(assigneeActorId ? { assignee_actor_id: assigneeActorId, } : {}), },)
      .where("id", "=", questId,)
      .where("status", "=", QuestStatus.Offered,)
      .executeTakeFirst();

    if (Number(updated.numUpdatedRows ?? 0,) === 0) { return false; }
    await trx.updateTable("quest_progress",).set({ status: QuestProgressStatus.Active, },).where(
      "quest_id",
      "=",
      questId,
    ).execute();

    return true;
  },);
}

/**
 * Fail a quest (e.g., deadline passed)
 * @param state
 * @param questId
 * @returns {Promise<void>}
 */
export async function fail(state: QuestState, questId: string,): Promise<void> {
  await transitionQuestStatus(state.db, questId, QuestStatus.Failed, QuestProgressStatus.Failed,);
}

/**
 * Abandon a quest (GM action)
 * @param state
 * @param questId
 * @returns {Promise<void>}
 */
export async function abandon(state: QuestState, questId: string,): Promise<void> {
  await transitionQuestStatus(state.db, questId, QuestStatus.Abandoned, QuestProgressStatus.Ignored,);
}

/**
 * Check time-based quests for deadline expiry
 * @param state
 * @param worldId
 * @returns {Promise<string[]>}
 */
export async function checkTimeQuests(state: QuestState, worldId: string,): Promise<string[]> {
  const now = new Date().toISOString();
  const timeQuests = await state.db
    .selectFrom("quests",)
    .select(["id", "type", "deadline", "config",],)
    .where("world_id", "=", worldId,)
    .where("status", "=", QuestStatus.Active,)
    .where("type", "=", QuestType.Time,)
    .execute();

  const expired: string[] = [];

  for (const quest of timeQuests) {
    if (!(quest.deadline && quest.deadline < now)) {
      continue;
    }

    await fail(state, quest.id,);
    expired.push(quest.id,);
  }

  return expired;
}

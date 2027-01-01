// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 300

import type { Kysely, } from "kysely";
import { checkChatAccess, } from "../../chat/service";
import { QuestStatus, } from "../../db/enums";
import type { QuestCategory as QuestCategoryEnum, QuestType as QuestTypeEnum, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { getChildLogger, getLogger, } from "../../logger";
import { notifyQuestUpdate, } from "../../notifications/service";
import { QuestEngine, } from "../../story/quest-engine";
import { checkQuestsEnabled, } from "../../story/quest-engine/gate";
import { QuestPrerequisitesError, QuestStateError, } from "../../story/quest-engine/lifecycle";
import type { QuestConfig, } from "../../story/types";
import { can, } from "../../users/permissions";
import { safeJsonStringify, } from "../../utils";
import { notFound, } from "../../validation/middleware";
import {
  HttpStatus,
  internalError,
  jsonCreated,
  jsonError,
  jsonNoContent,
  jsonPaginated,
  jsonResponse,
} from "../http-utils";


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 300


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 300
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 300

/**
 * Fail-closed world gate for the `rpg_quests` mechanic.
 * @param database
 * @param worldId
 * @returns 403 response when quests are disabled, else null
 */
async function questGate(database: Kysely<DB>, worldId: string,): Promise<Response | null> {
  const gate = await checkQuestsEnabled(database, worldId,);
  if (gate.allowed) { return null; }
  return jsonError({
    message: gate.reason ?? "RPG quests mechanics are not enabled for this world",
    status: HttpStatus.Forbidden,
  },);
}

export async function checkQuestAccess(
  database: Kysely<DB>,
  questId: string,
  userId: string | null,
  userRole: string | null,
) {
  const questRow = await database
    .selectFrom("quests",)
    .select(["world_id",],)
    .where("id", "=", questId,)
    .executeTakeFirst();

  if (!questRow) { return null; }
  const worldCheck = await database
    .selectFrom("worlds",)
    .select(["owner_id",],)
    .where("id", "=", questRow.world_id,)
    .executeTakeFirst();

  if (!worldCheck || (!can(userRole, "admin.world",) && worldCheck.owner_id !== userId)) { return null; }
  return questRow;
}

export async function checkWorldAccess(
  database: Kysely<DB>,
  worldId: string,
  userId: string | null,
  userRole: string | null,
) {
  const worldCheck = await database
    .selectFrom("worlds",)
    .select(["owner_id",],)
    .where("id", "=", worldId,)
    .executeTakeFirst();

  return !(!worldCheck || (!can(userRole, "admin.world",) && worldCheck.owner_id !== userId));
}
/** Quest statuses accepted by the optional `status` list filter. */
const QUEST_STATUS_VALUES: readonly string[] = [
  QuestStatus.Offered,
  QuestStatus.Active,
  QuestStatus.Completed,
  QuestStatus.Failed,
  QuestStatus.Abandoned,
];

export async function handleListQuests(
  database: Kysely<DB>,
  worldId: string,
  page: number,
  pageSize: number,
  userId: string | null,
  userRole: string | null,
  status?: string,
) {
  if (!(await checkWorldAccess(database, worldId, userId, userRole,))) {
    return jsonError({ message: "World not found", status: HttpStatus.NotFound, },);
  }

  const denied = await questGate(database, worldId,);
  if (denied) { return denied; }

  if (status !== undefined && !QUEST_STATUS_VALUES.includes(status,)) {
    return jsonError({ message: "Invalid quest status", status: HttpStatus.BadRequest, },);
  }

  // Explicit `status` selects exactly that status; omitted hides only
  // `abandoned` (the soft-deleted state) so the log carries
  // active/completed/failed history.
  const offset = (page - 1) * pageSize;
  const countResult = await database
    .selectFrom("quests",)
    .select(database.fn.countAll<number>().as("total",),)
    .where("world_id", "=", worldId,)
    .$if(status !== undefined, (qb,) => qb.where("status", "=", status as QuestStatus,),)
    .$if(status === undefined, (qb,) => qb.where("status", "!=", QuestStatus.Abandoned,),)
    .executeTakeFirst();

  const total = countResult?.total ?? 0;

  const quests = await database
    .selectFrom("quests",)
    .selectAll()
    .where("world_id", "=", worldId,)
    .$if(status !== undefined, (qb,) => qb.where("status", "=", status as QuestStatus,),)
    .$if(status === undefined, (qb,) => qb.where("status", "!=", QuestStatus.Abandoned,),)
    .orderBy("priority", "desc",)
    .limit(pageSize,)
    .offset(offset,)
    .execute();

  return jsonPaginated({ data: quests, total, page, pageSize, },);
}

export async function handleCreateQuest(
  database: Kysely<DB>,
  worldId: string,
  userId: string | null,
  userRole: string | null,
  body: Record<string, unknown>,
) {
  if (!(await checkWorldAccess(database, worldId, userId, userRole,))) {
    return jsonError({ message: "World not found", status: HttpStatus.NotFound, },);
  }

// hint: Logic changed on both sides. Requires understanding intent of each change.
// hint: Logic changed on both sides. Requires understanding intent of each change.
  const denied = await questGate(database, worldId,);
  if (denied) { return denied; }

  if (!body.name) { return jsonError({ message: "name is required", status: HttpStatus.BadRequest, },); }

  const questId = await new QuestEngine(database,).createQuest({
    worldId,
    creatorId: userId!,
    name: body.name as string,
    description: typeof body.description === "string" ? body.description : null,
    type: (body.type as QuestTypeEnum) ?? "collection",
    category: (body.category as QuestCategoryEnum) ?? "side",
    config: (body.config ?? {}) as QuestConfig,
    target: Number(body.target,) || 10,
    priority: Number(body.priority,) || 0,
    deadline: typeof body.deadline === "string" ? body.deadline : undefined,
    rewards: body.rewards && typeof body.rewards === "object"
      ? body.rewards as Record<string, unknown>
      : undefined,
    narrativeHooks: Array.isArray(body.narrativeHooks,)
      ? body.narrativeHooks as { progress: number; narrative: string }[]
      : undefined,
    giverActorId: typeof body.giverActorId === "string" ? body.giverActorId : undefined,
    assigneeActorId: typeof body.assigneeActorId === "string" ? body.assigneeActorId : undefined,
  },);

  return jsonCreated({ id: questId, },);
}

export async function handleQuest(
  database: Kysely<DB>,
  method: string,
  questId: string,
  userId: string | null,
  userRole: string | null,
  body?: Record<string, unknown>,
) {
  const questRow = await checkQuestAccess(database, questId, userId, userRole,);
  if (!questRow) { return notFound("Quest not found",); }

// hint: Logic changed on both sides. Requires understanding intent of each change.
// hint: Logic changed on both sides. Requires understanding intent of each change.
  const denied = await questGate(database, questRow.world_id,);
  if (denied) { return denied; }

  if (method === "GET") {
    const quest = await database
      .selectFrom("quests",)
      .selectAll()
      .where("id", "=", questId,)
      .executeTakeFirst();

    return quest ? jsonResponse(quest,) : notFound("Quest not found",);
  }

  const updates: Record<string, unknown> = {};
  if (body?.name != null) { updates.name = body.name; }
  if (body?.description !== undefined) { updates.description = body.description; }
  if (body?.priority != null) { updates.priority = body.priority; }
  if (typeof body?.target === "number" && Number.isFinite(body.target,)) {
    updates.target = body.target;
  }

  if (body?.deadline !== undefined) { updates.deadline = body.deadline; }
  if (body?.giverActorId !== undefined) {
    updates.giver_actor_id = typeof body.giverActorId === "string" ? body.giverActorId : null;
  }

  if (body?.assigneeActorId !== undefined) {
    updates.assignee_actor_id = typeof body.assigneeActorId === "string" ? body.assigneeActorId : null;
  }

  if (body?.rewards !== undefined) {
    const r = safeJsonStringify(body.rewards ?? {},);
    if (r.ok) { updates.rewards = r.value; }
  }

  if (body?.narrativeHooks !== undefined) {
    const hooks = Array.isArray(body.narrativeHooks,) ? body.narrativeHooks : [];
    const r = safeJsonStringify(hooks,);
    if (r.ok) { updates.narrative_hooks = r.value; }
  }

  if (Object.keys(updates,).length > 0) {
    updates.updated_at = new Date().toISOString();
    await database.updateTable("quests",).set(updates,).where("id", "=", questId,).execute();
  }

  const updated = await database
    .selectFrom("quests",)
    .selectAll()
    .where("id", "=", questId,)
    .executeTakeFirst();

  void notifyQuestUpdate(database, {
    worldId: questRow.world_id,
    questName: updated?.name ?? "Quest",
  },).catch((err,) => {
    getChildLogger("routes/quests",)?.warn("quest-update notification failed", { err, },);
  },);

  return jsonResponse(updated,);
}

export async function handleAbandonQuest(
  database: Kysely<DB>,
  questId: string,
  userId: string | null,
  userRole: string | null,
) {
  const questRow = await checkQuestAccess(database, questId, userId, userRole,);
  if (!questRow) { return notFound("Quest not found",); }

// hint: Logic changed on both sides. Requires understanding intent of each change.
// hint: Logic changed on both sides. Requires understanding intent of each change.
  const denied = await questGate(database, questRow.world_id,);
  if (denied) { return denied; }

  const engine = new QuestEngine(database,);
  await engine.abandon(questId,);
  return jsonNoContent();
}

export async function handleAcceptQuest(
  database: Kysely<DB>,
  questId: string,
  userId: string | null,
  userRole: string | null,
  body?: Record<string, unknown>,
) {
  const questRow = await checkQuestAccess(database, questId, userId, userRole,);
  if (!questRow) { return notFound("Quest not found",); }

// hint: Logic changed on both sides. Requires understanding intent of each change.
// hint: Logic changed on both sides. Requires understanding intent of each change.
  const denied = await questGate(database, questRow.world_id,);
  if (denied) { return denied; }

  const assigneeActorId = typeof body?.assigneeActorId === "string" ? body.assigneeActorId : undefined;
  let accepted: boolean;
  try {
    accepted = await new QuestEngine(database,).acceptQuest(questId, assigneeActorId,);
  } catch (error) {
    if (error instanceof QuestStateError || error instanceof QuestPrerequisitesError) {
      const notFound = error instanceof QuestStateError && error.code === "not_found";
      return jsonError({
        message: notFound ? "Quest not found" : error.message,
        status: notFound ? HttpStatus.NotFound : HttpStatus.Conflict,
      },);
    }

    return internalError(getLogger().child({ module: "routes/quests", },), "Failed to accept quest", error,);
  }

  const updated = await database.selectFrom("quests",).selectAll().where("id", "=", questId,).executeTakeFirst();
  return jsonResponse({ quest: updated, accepted, },);
}

export async function handleProgress(
  database: Kysely<DB>,
  questId: string,
  chatId: string | undefined,
  userId: string | null,
  userRole: string | null,
  body?: Record<string, unknown>,
) {
  const questRow = await checkQuestAccess(database, questId, userId, userRole,);
  if (!questRow) { return notFound("Quest not found",); }

  const denied = await questGate(database, questRow.world_id,);
  if (denied) { return denied; }

  const targetChatId = chatId ?? (body?.chatId as string | undefined);
  if (targetChatId) {
    const access = await checkChatAccess(database, targetChatId, userId, userRole,);
    if (!access.ok) { return notFound("Chat not found",); }
  }

  const engine = new QuestEngine(database,);
  if (chatId) {
    const progress = await engine.getChatProgress(questId, chatId,);
    return jsonResponse(progress ?? { questId, chatId, progress: 0, },);
  }

  const delta = Number(body?.delta,) || 1;
  const sourceMessageId = body?.sourceMessageId as string | undefined;
  const entry = await engine.advanceProgress(questId, body?.chatId as string, delta, sourceMessageId,);
  const questNameRow = await database
    .selectFrom("quests",)
    .select("name",)
    .where("id", "=", questId,)
    .executeTakeFirst();

  void notifyQuestUpdate(database, {
    worldId: questRow.world_id,
    chatId: body?.chatId as string | undefined,
    questName: questNameRow?.name ?? "Quest",
  },).catch((err,) => {
    getChildLogger("routes/quests",)?.warn("quest-progress notification failed", { err, },);
  },);

  return jsonResponse(entry,);
}

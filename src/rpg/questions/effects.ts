// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Question answer side effects.
 *
 * Applies a question's `effect` JSON best-effort: a missing quest/item or an
 * illegal quest transition skips the effect (logged) instead of failing the
 * answer. Applied effects are reported as human-readable labels plus chat
 * message fragments describing what happened.
 */
import type { Kysely, } from "kysely";
import { QuestStatus, } from "../../db/enums-story";
import type { DB, } from "../../db/schema";
import { giveToNpc, } from "../../story/items/placement";
import {
  requireQuestTransition,
  upsertQuestProgress,
} from "../../story/shared/quest-engine-utils";
import { getRpgLog, } from "../shared/rpg-service-utils";
import type { QuestionEffect, } from "./types";

/** */
function getLog() {
  return getRpgLog("questions:effects",);
}

/** Outcome of applying a question's effect. */
export interface AppliedEffects {
  /** Machine-ish labels, e.g. `quest:<id>:progress`, `item:<id>`. */
  effectsApplied: string[];
  /** Human-readable chat message fragments, e.g. `Quest "X" progress 3/5`. */
  messageParts: string[];
}

/**
 * Apply a question's effect on behalf of the answering actor.
 * @param db - Database handle.
 * @param chatId - Chat the question belongs to (progress-row scope).
 * @param answeredBy - Actor id receiving granted items.
 * @param effect - Parsed effect JSON (`{}` = no-op).
 * @returns The labels and message fragments of everything that applied.
 */
export async function applyQuestionEffects(
  db: Kysely<DB>,
  chatId: string,
  answeredBy: string,
  effect: QuestionEffect,
): Promise<AppliedEffects> {
  const effectsApplied: string[] = [];
  const messageParts: string[] = [];

  const chat = await db.selectFrom("chats",).select("world_id",)
    .where("id", "=", chatId,).executeTakeFirst();

  const chatWorldId = chat?.world_id ?? null;

  if (effect.quest?.questId) {
    await applyQuestEffect(
      db,
      chatId,
      chatWorldId,
      effect.quest,
      effectsApplied,
      messageParts,
    );
  }

  if (effect.grantItemId) {
    await applyItemGrant(
      db,
      chatWorldId,
      answeredBy,
      effect.grantItemId,
      effectsApplied,
      messageParts,
    );
  }

  return { effectsApplied, messageParts, };
}

/**
 * Advance or complete a quest, mirroring the quest engine's
 * progress-apply semantics (delta clamped at the quest target).
 * @param db
 * @param chatId
 * @param chatWorldId - World the answering chat belongs to (write scope).
 * @param questEffect
 * @param effectsApplied
 * @param messageParts
 * @returns The quest's world id when the effect applied, else `null`.
 */
async function applyQuestEffect(
  db: Kysely<DB>,
  chatId: string,
  chatWorldId: string | null,
  questEffect: NonNullable<QuestionEffect["quest"]>,
  effectsApplied: string[],
  messageParts: string[],
): Promise<string | null> {
  const quest = await db.selectFrom("quests",).selectAll()
    .where("id", "=", questEffect.questId,).executeTakeFirst();

  if (!quest) {
    getLog().warn("Question effect: quest not found", { questId: questEffect.questId, },);
    return null;
  }

  if (!chatWorldId || quest.world_id !== chatWorldId) {
    getLog().warn("Question effect: quest is outside the chat world", {
      questId: quest.id,
      chatWorldId,
      questWorldId: quest.world_id,
    },);

    return null;
  }

  if (quest.status === QuestStatus.Completed) {
    getLog().warn("Question effect: quest already completed", { questId: quest.id, },);
    return null;
  }

  try {
    const delta = questEffect.progressDelta ?? 0;
    const newProgress = Math.min(Math.max(quest.progress + delta, 0,), quest.target,);
    const completed = questEffect.complete === true || newProgress >= quest.target;

    if (completed) {
      // Completion is a status transition — an already-terminal quest skips
      // the effect instead of failing the answer (best-effort).
      await requireQuestTransition(db, quest.id, QuestStatus.Completed,);
    }

    await db.updateTable("quests",)
      .set({
        progress: newProgress,
        ...(completed && {
          status: QuestStatus.Completed,
          completed_at: new Date().toISOString(),
        }),
      },)
      .where("id", "=", quest.id,)
      .execute();

    await upsertQuestProgress(db, quest.id, chatId, newProgress, completed,);

    if (delta !== 0) {
      effectsApplied.push(`quest:${quest.id}:progress`,);
      messageParts.push(`Quest "${quest.name}" progress ${newProgress}/${quest.target}`,);
    }

    if (completed) {
      effectsApplied.push(`quest:${quest.id}:complete`,);
      messageParts.push(`Quest "${quest.name}" completed`,);
    }

    return quest.world_id;
  } catch (error) {
    getLog().warn("Question effect: quest update skipped", {
      questId: quest.id,
      error: error instanceof Error ? error.message : String(error,),
    },);

    return null;
  }
}

/**
 * Grant an item definition to the answering actor's inventory as a
 * `world_items` instance via the guarded `giveToNpc` path (durability init,
 * unique-slot check, 016 state invariant). Skips when the item is outside
 * the chat's world; any grant failure is logged and skips the effect.
 * @param db
 * @param chatWorldId - World the answering chat belongs to (write scope).
 * @param answeredBy
 * @param grantItemId
 * @param effectsApplied
 * @param messageParts
 */
async function applyItemGrant(
  db: Kysely<DB>,
  chatWorldId: string | null,
  answeredBy: string,
  grantItemId: string,
  effectsApplied: string[],
  messageParts: string[],
): Promise<void> {
  if (!chatWorldId) {
    getLog().warn("Question effect: no world context for item grant", { grantItemId, },);
    return;
  }

  const item = await db.selectFrom("items",).selectAll()
    .where("id", "=", grantItemId,)
    .where("world_id", "=", chatWorldId,)
    .executeTakeFirst();

  if (!item) {
    getLog().warn("Question effect: item definition not found in chat world", {
      grantItemId,
      chatWorldId,
    },);

    return;
  }

  try {
    await giveToNpc({ db, }, item.id, answeredBy, chatWorldId, 1,);
  } catch (error) {
    getLog().warn("Question effect: item grant skipped", {
      grantItemId,
      error: error instanceof Error ? error.message : String(error,),
    },);

    return;
  }

  effectsApplied.push(`item:${item.id}`,);
  messageParts.push(`Received: ${item.name}`,);
}

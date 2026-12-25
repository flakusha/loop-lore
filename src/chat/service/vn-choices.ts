// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * VN Choice Card backend (C7 Phase 4).
 *
 * Service layer for listing and selecting VN choice cards. Choices are stored
 * in the `vn_choices` table; the LLM generation layer creates them during
 * story generation.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { getLogger, } from "../../logger";
import { safeJsonParse, } from "../../utils";
import type { ServiceError, } from "./types";
import {
  applyVnImpacts,
  markVnChoiceSelectionApplied,
  recordVnChoiceSelection,
} from "./vn-impacts";

// ── Types ──────────────────────────────────────────────────────────────────

/** */
export interface VnChoice {
  id: string;
  chat_id: string;
  scene_index: number;
  label: string;
  description: string | null;
  consequences: Record<string, unknown>;
  relationship_impact: Record<string, number>;
  mood_impact: Record<string, number>;
  unlock_conditions: Record<string, unknown>;
  selected: number;
  selected_at: string | null;
  created_at: string;
}

/** */
export interface ListVnChoicesParams {
  chatId: string;
  sceneIndex: number;
}

/** */
export type ListVnChoicesResult = ServiceError | { ok: true; choices: VnChoice[] };

/** */
export interface SelectVnChoiceParams {
  chatId: string;
  choiceId: string;
  /** User who selected; resolves the actor the impacts land on. */
  actingUserId: string;
}

/** */
export interface SelectVnChoiceSuccess {
  ok: true;
  choice: VnChoice;
  /** Location ID if this choice triggers a location change. */
  locationId?: string;
  /**
   * When the choice's impacts were written to the character systems; null
   * when application had no targets or failed (the selection still stands).
   */
  appliedAt: string | null;
  /** Available sibling choices dismissed by this pick (they no longer block sends). */
  dismissedSiblings: number;
}

/** */
export type SelectVnChoiceResult = SelectVnChoiceSuccess | ServiceError;

/** Successful dismissal of a pending VN choice. */
export interface DismissVnChoiceSuccess {
  ok: true;
  choiceId: string;
}

/** */
export type DismissVnChoiceResult = DismissVnChoiceSuccess | ServiceError;

// ── Helpers ────────────────────────────────────────────────────────────────

/**
 * @param raw
 * @param raw.id
 * @param raw.chat_id
 * @param raw.scene_index
 * @param raw.label
 * @param raw.description
 * @param raw.consequences
 * @param raw.relationship_impact
 * @param raw.mood_impact
 * @param raw.unlock_conditions
 * @param raw.status
 * @param raw.selected_at
 * @param raw.created_at
 * @returns void
 */
function parseVnChoice(raw: {
  id: string;
  chat_id: string;
  scene_index: number;
  label: string;
  description: string | null;
  consequences: string;
  relationship_impact: string;
  mood_impact: string;
  unlock_conditions: string;
  status: string;
  selected_at: string | null;
  created_at: string;
},): VnChoice {
  const parsedConsequences = safeJsonParse<Record<string, unknown>>(raw.consequences,);
  const parsedRelationshipImpact = safeJsonParse<Record<string, number>>(raw.relationship_impact,);
  const parsedMoodImpact = safeJsonParse<Record<string, number>>(raw.mood_impact,);
  const parsedUnlockConditions = safeJsonParse<Record<string, unknown>>(raw.unlock_conditions,);

  return {
    id: raw.id,
    chat_id: raw.chat_id,
    scene_index: raw.scene_index,
    label: raw.label,
    description: raw.description,
    consequences: parsedConsequences.ok ? parsedConsequences.value : {},
    relationship_impact: parsedRelationshipImpact.ok ? parsedRelationshipImpact.value : {},
    mood_impact: parsedMoodImpact.ok ? parsedMoodImpact.value : {},
    unlock_conditions: parsedUnlockConditions.ok ? parsedUnlockConditions.value : {},
    selected: raw.status === "selected" ? 1 : 0,
    selected_at: raw.selected_at,
    created_at: raw.created_at,
  };
}

// ── List choices ────────────────────────────────────────────────────────────

/**
 * List available VN choices for a given chat and scene index.
 * Returns only "available" (not yet selected) choices.
 * @param database
 * @param params
 * @returns void
 */
export async function listVnChoices(
  database: Kysely<DB>,
  params: ListVnChoicesParams,
): Promise<ListVnChoicesResult> {
  const { chatId, sceneIndex, } = params;

  const rows = await database
    .selectFrom("vn_choices",)
    .select([
      "id",
      "chat_id",
      "scene_index",
      "label",
      "description",
      "consequences",
      "relationship_impact",
      "mood_impact",
      "unlock_conditions",
      "status",
      "selected_at",
      "created_at",
    ],)
    .where("chat_id", "=", chatId,)
    .where("scene_index", "=", sceneIndex,)
    .where("status", "=", "available",)
    .orderBy("created_at", "asc",)
    .execute();

  const choices = Array.from(rows, (row,) => parseVnChoice(row,),);

  return { ok: true, choices, };
}

// ── Select choice ──────────────────────────────────────────────────────────

/**
 * Select a VN choice: marks it as selected with a timestamp, records the
 * selection history row, and applies the choice's relationship/mood impacts
 * to the character systems.
 *
 * If the choice has a "location" consequence, the `locationId` field in the
 * result can be used to trigger a location change (the caller handles the
 * `PUT /api/chats/:id/location` call).
 *
 * Side effects after the single-shot status flip are individually guarded: a
 * failing history insert or impact write never loses the selection — it only
 * leaves `appliedAt` null (see the response contract).
 * @param database
 * @param params
 * @returns void
 */
export async function selectVnChoice(
  database: Kysely<DB>,
  params: SelectVnChoiceParams,
): Promise<SelectVnChoiceResult> {
  const { chatId, choiceId, actingUserId, } = params;

  const row = await database
    .selectFrom("vn_choices",)
    .select([
      "id",
      "chat_id",
      "scene_index",
      "label",
      "description",
      "consequences",
      "relationship_impact",
      "mood_impact",
      "unlock_conditions",
      "status",
      "selected_at",
      "created_at",
    ],)
    .where("id", "=", choiceId,)
    .where("chat_id", "=", chatId,)
    .executeTakeFirst();

  if (!row) {
    return { code: "not_found", message: "Choice not found", };
  }

  const now = new Date().toISOString();

  // The status predicate makes the selection single-shot. Without it two
  // concurrent selects both return ok and the second silently overwrites the
  // first, so the client believes it chose while the row records another.
  const updated = await database
    .updateTable("vn_choices",)
    .set({ status: "selected", selected_at: now, },)
    .where("id", "=", choiceId,)
    .where("status", "=", "available",)
    .executeTakeFirst();

  if (Number(updated.numUpdatedRows ?? 0,) === 0) {
    return { code: "bad_request", message: "Choice already selected", };
  }

  const parsed = parseVnChoice(row,);
  parsed.selected = 1;
  parsed.selected_at = now;

  // Extract location consequence if present
  let locationId: string | undefined;
  if (parsed.consequences && typeof parsed.consequences === "object") {
    const loc = parsed.consequences.location;
    if (typeof loc === "string") {
      locationId = loc;
    }
  }

  // History + consequence write-back run inside a single transaction: a
  // failure anywhere rolls the whole write-back back, so an unstamped
  // (appliedAt null) selection means nothing was applied to the character
  // systems. The selection itself (the flip above already won the single-shot
  // race) is kept — only appliedAt stays null.
  let appliedAt: string | null = null;
  let dismissedSiblings = 0;
  try {
    appliedAt = await database.transaction().execute(async (trx,) => {
      const selectionId = await recordVnChoiceSelection(trx, {
        chatId,
        choiceId,
        sceneIndex: parsed.scene_index,
        relationshipImpact: parsed.relationship_impact,
        moodImpact: parsed.mood_impact,
        selectedBy: actingUserId,
      },);

      const applied = await applyVnImpacts(trx, {
        chatId,
        actingUserId,
        relationshipImpact: parsed.relationship_impact,
        moodImpact: parsed.mood_impact,
      },);

      // A pick resolves the pending decision set: dismiss every other
      // available choice in this chat inside the same transaction, so the
      // turn-send gate (any `available` row blocks) reopens atomically.
      const dismissed = await trx.updateTable("vn_choices",).set({ status: "dismissed", },).where(
        "chat_id",
        "=",
        chatId,
      ).where("id", "!=", choiceId,).where("status", "=", "available",).executeTakeFirst();

      dismissedSiblings = Number(dismissed.numUpdatedRows ?? 0,);

      // Only stamp when something was actually touched; a chat with no
      // character participants has no consequence to acknowledge.
      if (applied.moodActorIds.length > 0 || applied.relationshipActorIds.length > 0) {
        return await markVnChoiceSelectionApplied(trx, selectionId,);
      }

      return null;
    },);
  } catch (error) {
    getLogger().child({ module: "vn-choices", },).error(
      "VN choice consequence write-back failed (selection kept)",
      error instanceof Error ? error : new Error(String(error,),),
      { chatId, choiceId, },
    );

    dismissedSiblings = 0;
  }

  return { ok: true, choice: parsed, locationId, appliedAt, dismissedSiblings, };
}

/**
 * Dismiss a pending choice so it stops blocking free sends.
 *
 * The escape hatch out of the VN decision gate. It writes `status`
 * (`dismissed`) rather than a `dismissed_at` timestamp on purpose: a timestamp
 * would leave `status='available'`, so the gate's pending query would keep
 * matching and the chat would stay permanently blocked.
 * @param database
 * @param params
 * @param params.chatId - Chat session ID
 * @param params.choiceId - Choice ID to dismiss
 * @returns {Promise<DismissVnChoiceResult>}
 */
export async function dismissVnChoice(
  database: Kysely<DB>,
  params: { chatId: string; choiceId: string },
): Promise<DismissVnChoiceResult> {
  const { chatId, choiceId, } = params;

  // chat_id in the WHERE so a choice from another chat reads as not_found
  // rather than leaking existence (IDOR guard).
  const updated = await database
    .updateTable("vn_choices",)
    .set({ status: "dismissed", },)
    .where("id", "=", choiceId,)
    .where("chat_id", "=", chatId,)
    .where("status", "=", "available",)
    .executeTakeFirst();

  // Zero rows covers both "no such choice in this chat" and "already
  // resolved" — neither should be reported as a fresh dismissal.
  if (Number(updated.numUpdatedRows ?? 0,) === 0) {
    return { code: "not_found", message: "Choice not found or already resolved", };
  }

  return { ok: true, choiceId, };
}

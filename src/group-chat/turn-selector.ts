// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Group Chat Turn Selector
 *
 * Decides which actor generates next in a group chat.
 * Wraps the TurnManager with group-chat-specific logic:
 * - @mention override (skip strategy, generate as mentioned actor)
 * - Context-mention boost (actors mentioned recently get weight bump)
 * - Pause check (no generation when paused)
 * - Talkativity-weighted selection via turn strategies
 *
 * Design: This is the entry point called by triggerAutoGeneration().
 * It does NOT handle prompt assembly — callers do that after selection.
 */
import type { Kysely, } from "kysely";
import { isMuted, } from "../chat/moderation";
import type { Config, } from "../config/schema";
import { TurnStrategy, } from "../db/enums";
import type { TurnStrategy as TurnStrategyType, } from "../db/enums";
import type { DB, } from "../db/schema";
import { getLogger, type Logger, } from "../logger";
import { resolveTurnClassifierPick, TURN_SELECTION_STOP, } from "../turning/classifier-selection";
import type { TurnClassifierPick, } from "../turning/classifier-selection";
import { fetchSkipCooldowns, } from "../turning/skip-cooldown";
import { TurnManager, } from "../turning/turn-manager";
import type { GroupTurnContext, } from "../turning/types";
import { safeJsonParse, } from "../utils";
import { extractMentionedActorIds, } from "./mention-parser";

const log: Logger = new Proxy({} as Logger, {
  /**
   * @param {unknown} _target
   * @param {unknown} prop
   * @returns {any}
   */
  get(_target, prop,) {
    const instance = getLogger().child({ module: "group-turn-selector", },);
    return Reflect.get(instance, prop,);
  },
},);

/** */
export interface TurnSelectorOptions {
  db: Kysely<DB>;
  chatId: string;
  /** User's message text (for @mention parsing) */
  userMessage?: string;
  /**
   * Application config — enables the classifier selection path
   * (FEAT-classifier-backed-actor-and-beat-selection) for strategies that
   * consult it (quest_driven / hybrid / ai_selector). Omit for the pure
   * deterministic path.
   */
  config?: Config;
  /** Acting user id — BYO apiKey resolution for the classifier call. */
  userId?: string;
}

/**
 * Actor IDs currently impersonated in this chat's scope.
 *
 * Excluded from AI turn selection — a user impersonating a character drives
 * that character's turns, not the LLM. Scope mirrors updateImpersonation()
 * (chat/service/participants.ts): chats sharing the same world AND
 * current_location_id AND timeline_id; detached chats fall back to world
 * level (still timeline-scoped); world-less chats to the chat itself.
 * @param db
 * @param chatId
 * @returns Impersonated actor IDs in scope.
 */
export async function fetchImpersonatedActorIds(db: Kysely<DB>, chatId: string,): Promise<Set<string>> {
  const chat = await db
    .selectFrom("chats",)
    .select(["world_id", "current_location_id", "timeline_id",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  let impersonatedQuery = db
    .selectFrom("chat_participants",)
    .innerJoin("chats", "chats.id", "chat_participants.chat_id",)
    .select("chat_participants.impersonate_actor_id",)
    .where("chat_participants.impersonate_actor_id", "is not", null,);

  if (chat?.world_id) {
    impersonatedQuery = impersonatedQuery.where("chats.world_id", "=", chat.world_id,);
    if (chat.current_location_id) {
      impersonatedQuery = impersonatedQuery
        .where("chats.current_location_id", "=", chat.current_location_id,);
    }

    // Timeline scope is unconditional (NOT NULL DEFAULT 'prime'), exactly
    // as in updateImpersonation(): without it, impersonating a character
    // in one timeline suppresses their AI turns in every other timeline
    // of the same world+location.
    impersonatedQuery = impersonatedQuery
      .where("chats.timeline_id", "=", chat.timeline_id,);
  } else {
    impersonatedQuery = impersonatedQuery.where("chat_participants.chat_id", "=", chatId,);
  }

  const rows = await impersonatedQuery.execute();

  return new Set(
    rows.map((r,) => r.impersonate_actor_id).filter((id,): id is string => id !== null),
  );
}

/**
 * Select the next actor to generate in a group chat.
 * @param options
 * @returns Actor ID to generate as, or null if no generation should occur
 */
export async function selectNextGroupActor(options: TurnSelectorOptions,): Promise<string | null> {
  const { db, chatId, userMessage, config, userId, } = options;

  // Fetch chat config
  const chat = await db
    .selectFrom("chats",)
    .select(["type", "mode", "turn_strategy", "story_state",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  if (chat?.type !== "group") { return null; }

  // Check if paused (stored in story_state JSON or a dedicated flag)
  const isPaused = checkPaused(chat.story_state,);
  if (isPaused) {
    log.debug("Group chat paused, skipping generation",);
    return null;
  }

  // Fetch AI participants (exclude users — they don't auto-generate)
  const participants = await db
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .select([
      "chat_participants.actor_id",
      "actors.actor_type",
      "actors.agent_type",
      "actors.display_name",
      "chat_participants.talkativity",
      "chat_participants.muted_until",
    ],)
    .where("chat_participants.chat_id", "=", chatId,)
    .where("actors.agent_type", "!=", "none",)
    .execute();

  const aiParticipants: (typeof participants)[number][] = [];
  const now = Date.now();
  // Impersonated actors never auto-generate — the impersonating user speaks
  // for them, not the LLM (parity with group-cascade.ts).
  const impersonatedActorIds = await fetchImpersonatedActorIds(db, chatId,);
  for (const p of participants) {
    // Outbound mute enforcement (TASK-chat-feature-moderation AC3): a
    // muted actor never generates, so they are not mention-eligible.
    if (
      p.actor_type !== "user" && !isMuted({ muted_until: p.muted_until, }, now,) &&
      !impersonatedActorIds.has(p.actor_id,)
    ) {
      aiParticipants.push(p,);
    }
  }

  if (aiParticipants.length === 0) { return null; }

  // @mention override: if user mentioned someone, they get priority
  if (userMessage && aiParticipants.length > 0) {
    const mentionedIds = extractMentionedActorIds(
      userMessage,
      Array.from(aiParticipants, (p,) => ({ actorId: p.actor_id, displayName: p.display_name, }),),
    );

    if (mentionedIds.length > 0) {
      // Skip cooldown parity with the per-chat manager (AC6): a mentioned
      // actor sitting out their cooldown must not win the override — fall
      // through to manager selection, which applies the same filter.
      const cooling = await fetchSkipCooldowns(db, chatId,);
      const eligibleIds = mentionedIds.filter((id,) => !cooling.has(id,));
      if (eligibleIds.length > 0) {
        // Pick the first eligible mentioned actor (or could cycle through them).
        const selectedId = eligibleIds[0]!;
        log.info("@mention override", { selectedActorId: selectedId, mentioned: eligibleIds, },);
        return selectedId;
      }
    }
  }

  // Build context for turn strategy
  const recentActorIds = await getRecentActorIds(db, chatId, 5,);
  const strategy = chat.turn_strategy as TurnStrategyType | undefined;

  // Classifier selection path (FEAT-classifier-backed-actor-and-beat-selection):
  // only the pick-consulting strategies pay for the aux call. Unset strategy
  // defaults to hybrid (turn-manager state), so it counts as consulting.
  // The @mention override above already returned, so explicit mentions
  // always win over the classifier. On any failure the pick stays null and
  // the strategy falls back to its deterministic behavior.
  const strategyConsultsClassifier = strategy === undefined ||
    strategy === TurnStrategy.QuestDriven ||
    strategy === TurnStrategy.Hybrid ||
    strategy === TurnStrategy.AiSelector;

  let classifierPick: TurnClassifierPick | null = null;
  if (config && strategyConsultsClassifier) {
    classifierPick = await resolveTurnClassifierPick({
      config,
      db,
      chatId,
      userId,
      userMessage,
      participants: Array.from(
        aiParticipants,
        (p,) => ({ actorId: p.actor_id, displayName: p.display_name, }),
      ),
    },);
  }

  // ai_selector STOP verdict ends the round with no next actor. Other
  // strategies ignore STOP through classifierPickActorId and fall back to
  // their deterministic behavior.
  if (strategy === TurnStrategy.AiSelector && classifierPick?.actorId === TURN_SELECTION_STOP) {
    log.info("AI selector ended the round (STOP)", { chatId, },);
    return null;
  }

  const context: GroupTurnContext = {
    chatMode: "group",
    isPaused: false,
    recentActorIds,
    classifierPick: classifierPick ?? undefined,
  };

  // Use TurnManager for strategy-based selection
  const turnManager = new TurnManager({ db, chatId, },);
  await turnManager.initialize();

  const selectedId = await turnManager.selectNextActor(strategy, context,);

  if (selectedId) {
    log.info("Turn selected", { actorId: selectedId, strategy: chat.turn_strategy, },);
  }

  return selectedId;
}

/**
 * Check if a chat is paused from story_state JSON.
 * @param storyState
 * @returns {boolean}
 */
export function checkPaused(storyState: string | null,): boolean {
  if (!storyState) { return false; }
  // `safeJsonParse` reports `{ ok: true, value: null }` for the literal `null`
  // (and for any scalar), so the value must be null-checked before the field
  // read — otherwise a `story_state` of `"null"` throws a TypeError.
  const result = safeJsonParse<{ isPaused?: boolean } | null>(storyState,);
  return result.ok && result.value?.isPaused === true;
}

/**
 * Get actor IDs from the last N messages (for context-mention boost).
 * @param db
 * @param chatId
 * @param limit
 */
async function getRecentActorIds(db: Kysely<DB>, chatId: string, limit: number,): Promise<string[]> {
  const recent = await db
    .selectFrom("messages",)
    .select("actor_id",)
    .where("chat_id", "=", chatId,)
    .orderBy("created_at", "desc",)
    .limit(limit,)
    .execute();

  return [...new Set(Array.from(recent, (m,) => m.actor_id,),),];
}

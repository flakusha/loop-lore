// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Actor/character selection for auto-generation.
 *
 * Resolves which actor generates the next message: for group chats either a
 * pre-selected cascade actor or the next actor by turn selection; for single
 * chats the non-user participant. Returns null when no actor can be chosen
 * (caller bails out of generation).
 */
import type { Kysely, } from "kysely";
import { isMuted, } from "../../chat/moderation";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { fetchImpersonatedActorIds, } from "../../group-chat/impersonation-scope";
import { selectNextGroupActor, } from "../../group-chat/turn-selector";
import { getLogger, } from "../../logger";

/** */
export interface ResolveActorOpts {
  /** Chat row subset read by the caller (type is used for branch selection). */
  type: string | undefined;
  /** Pre-selected cascade actor (overrides turn selection). */
  cascadeActorId?: string;
  /** User's message text — used for group-chat turn selection. */
  userMessage?: string;
  /** Application config — enables the classifier turn-selection path. */
  config?: Config;
  chatId: string;
  userId: string;
}

/** */
export interface ResolvedActor {
  characterId: string;
  characterName: string;
}

/**
 * Resolve the actor that should generate the next message.
 * @param database
 * @param opts
 * @returns The resolved actor, or null when no eligible actor exists (group
 *   turn selection yielded nothing, or the single-chat participant is missing).
 */
export async function resolveActor(
  database: Kysely<DB>,
  opts: ResolveActorOpts,
): Promise<ResolvedActor | null> {
  const { type, cascadeActorId, userMessage, chatId, userId, } = opts;

  if (type === "group") {
    if (cascadeActorId) {
      // chat_participants.actor_id is NOT NULL REFERENCES actors.id with no
      // ON DELETE action and PRAGMA foreign_keys is ON, so an eligible
      // membership row always has its actor row — the name lookup cannot fail.
      const cascadeName = await verifyCascadeActor({ database, chatId, cascadeActorId, },);
      if (cascadeName === null) { return null; }
      return { characterId: cascadeActorId, characterName: cascadeName, };
    }

    const selectedId = await selectNextGroupActor({
      db: database,
      chatId,
      userMessage,
      config: opts.config,
      userId: opts.userId,
    },);

    if (!selectedId) { return null; }
    const selectedName = await actorName(database, selectedId,);
    if (!selectedName) { return null; }
    return { characterId: selectedId, characterName: selectedName, };
  }

  // Direct multi-LLM rotation (variant 6): with more than one non-user
  // participant, the actor that just spoke must yield — pick the
  // eligible candidate that did not send the most recent message
  // instead of the same `executeTakeFirst()` row every turn.
  const candidates = await database
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .where("chat_participants.chat_id", "=", chatId,)
    .where("chat_participants.actor_id", "!=", userId,)
    .select(["actors.id", "actors.display_name", "chat_participants.muted_until",],)
    .orderBy("actors.display_name",)
    .execute();

  // Outbound mute enforcement (TASK-chat-feature-moderation AC3): a
  // muted chat partner must not generate until muted_until elapses.
  const now = Date.now();
  const eligible = candidates.filter((c,) => {
    if (isMuted(c, now,)) {
      logMuteSuppress(chatId, c.id,);
      return false;
    }

    return true;
  },);

  if (eligible.length === 0) { return null; }
  if (eligible.length === 1) {
    const only = eligible[0]!;
    return { characterId: only.id, characterName: only.display_name, };
  }

  const lastMessage = await database
    .selectFrom("messages",)
    .select("actor_id",)
    .where("chat_id", "=", chatId,)
    .orderBy("created_at", "desc",)
    .limit(1,)
    .executeTakeFirst();

  const next = eligible.find((c,) => c.id !== lastMessage?.actor_id) ?? eligible[0]!;
  return { characterId: next.id, characterName: next.display_name, };
}

/**
 * Verify a pre-selected cascade actor is still eligible to generate and
 * resolve its display name in the same query.
 *
 * Cascade mode: the id arrives from the prior cascade depth and may be stale
 * (actor left) or forged (direct triggerAutoGeneration call). Rejects muted
 * actors (TASK-chat-feature-moderation AC3) and impersonated actors (the
 * impersonating user speaks for them, not the LLM — parity with
 * group-cascade.ts).
 * @param options
 * @param options.database
 * @param options.chatId
 * @param options.cascadeActorId
 * @returns The actor display name when the actor may generate, otherwise null.
 */
async function verifyCascadeActor(options: {
  database: Kysely<DB>;
  chatId: string;
  cascadeActorId: string;
},): Promise<string | null> {
  const { database, chatId, cascadeActorId, } = options;
  const membership = await database
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .select(["chat_participants.actor_id", "chat_participants.muted_until", "actors.display_name",],)
    .where("chat_id", "=", chatId,)
    .where("actor_id", "=", cascadeActorId,)
    .executeTakeFirst();

  if (!membership) { return null; }
  if (isMuted(membership, Date.now(),)) {
    logMuteSuppress(chatId, cascadeActorId,);
    return null;
  }

  if ((await fetchImpersonatedActorIds(database, chatId,)).has(cascadeActorId,)) {
    getLogger().child({ module: "auto-gen", },).info(
      "impersonated actor — outbound generation suppressed",
      { chatId, actorId: cascadeActorId, },
    );

    return null;
  }

  return membership.display_name;
}

/**
 * Structured log for an outbound-mute suppression (audit trail for the
 * moderation AC — generation deliberately did not run).
 * @param chatId
 * @param actorId
 */
function logMuteSuppress(chatId: string, actorId: string,): void {
  getLogger().child({ module: "auto-gen", },).info(
    "muted actor — outbound generation suppressed",
    { chatId, actorId, },
  );
}

/**
 * Look up an actor's display name.
 * @param database
 * @param actorId
 * @returns The display name, or null when the actor row is gone.
 */
async function actorName(database: Kysely<DB>, actorId: string,): Promise<string | null> {
  const row = await database
    .selectFrom("actors",)
    .select("display_name",)
    .where("id", "=", actorId,)
    .executeTakeFirst();

  return row?.display_name ?? null;
}

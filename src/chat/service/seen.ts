// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Message seen-state service layer.
 *
 * Viewership ledger covering both human users and AI characters (via
 * `actor_id`). Reuses `checkChatAccess` from `./access` so access policy stays
 * consistent with reactions and other message interactions.
 */
import { type Kysely, sql, } from "kysely";
import { ChatParticipantRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { can, } from "../../users/permissions";
import { checkChatAccess, } from "./access";
import type { ServiceError, } from "./types";

/** */
export interface SeenStateRecord {
  messageId: string;
  actorId: string;
  state: "unseen" | "processing" | "seen";
  seenAt: string | null;
}

/**
 * Load the message and require it to belong to `chatId`.
 * @param db
 * @param messageId
 * @param chatId
 * @returns a not_found error when the message is missing or in another chat
 */
async function requireMessageInChat(
  db: Kysely<DB>,
  messageId: string,
  chatId: string,
): Promise<ServiceError | null> {
  const message = await db
    .selectFrom("messages",)
    .select("chat_id",)
    .where("id", "=", messageId,)
    .executeTakeFirst();

  if (!message || message.chat_id !== chatId) {
    return { code: "not_found", message: "Message not found", };
  }

  return null;
}

/**
 * Whether the caller may act for `actorId`: their own actor, or any actor when
 * they own/manage the chat (owner, GM) or are an admin.
 * @param db
 * @param chatId
 * @param actorId
 * @param userId
 * @param userRole
 */
async function mayActForActor(
  db: Kysely<DB>,
  chatId: string,
  actorId: string,
  userId: string,
  userRole: string | null,
): Promise<boolean> {
  if (can(userRole, "admin.chat",)) { return true; }

  const actor = await db
    .selectFrom("actors",)
    .select(["user_id", "owner_id",],)
    .where("id", "=", actorId,)
    .executeTakeFirst();

  if (actor && (actor.user_id === userId || actor.owner_id === userId)) { return true; }

  const owner = await db
    .selectFrom("chat_owners",)
    .select("user_id",)
    .where("chat_id", "=", chatId,)
    .where("user_id", "=", userId,)
    .executeTakeFirst();

  if (owner) { return true; }

  const manager = await db
    .selectFrom("chat_participants",)
    .select("actor_id",)
    .where("chat_id", "=", chatId,)
    .where("actor_id", "=", userId,)
    .where("role_in_chat", "in", [ChatParticipantRole.Owner, ChatParticipantRole.Gm,],)
    .executeTakeFirst();

  return !!manager;
}

/**
 * Get the grouped viewer list for a message.
 * @param db
 * @param messageId
 * @param chatId
 * @param userId
 * @param userRole
 * @returns `{ ok: true, viewers }` or a `ServiceError` (404/403).
 */
export async function getMessageSeen(
  db: Kysely<DB>,
  messageId: string,
  chatId: string,
  userId: string,
  userRole: string | null,
): Promise<
  | { ok: true; viewers: { actorId: string; state: string; seenAt: string | null }[] }
  | ServiceError
> {
  const access = await checkChatAccess(db, chatId, userId, userRole,);
  if (!access.ok) { return access.error; }

  const messageError = await requireMessageInChat(db, messageId, chatId,);
  if (messageError) { return messageError; }

  const rows = await db
    .selectFrom("message_seen",)
    .select(["actor_id", "state", "seen_at",],)
    .where("message_id", "=", messageId,)
    .execute();

  return {
    ok: true,
    viewers: rows.map((r,) => ({
      actorId: r.actor_id,
      state: r.state,
      seenAt: r.seen_at ?? null,
    })),
  };
}

/**
 * Record a seen-state for an actor on a message.
 *
 * Upserts the `(message_id, actor_id)` ledger row. The message must belong to
 * `chatId`, and the caller may only act for its own actor unless it owns,
 * manages, or administers the chat.
 * @param db
 * @param messageId
 * @param chatId
 * @param actorId
 * @param userId
 * @param userRole
 * @param state
 * @returns `{ ok: true }` or a `ServiceError`.
 */
export async function recordMessageSeen(
  db: Kysely<DB>,
  messageId: string,
  chatId: string,
  actorId: string,
  userId: string,
  userRole: string | null,
  state: "unseen" | "processing" | "seen" = "seen",
): Promise<{ ok: true } | ServiceError> {
  const access = await checkChatAccess(db, chatId, userId, userRole,);
  if (!access.ok) { return access.error; }

  const messageError = await requireMessageInChat(db, messageId, chatId,);
  if (messageError) { return messageError; }

  if (!(await mayActForActor(db, chatId, actorId, userId, userRole,))) {
    return { code: "forbidden", message: "Cannot act for this actor", };
  }

  const now = new Date().toISOString();
  await db
    .insertInto("message_seen",)
    .values({
      id: `ms-${messageId}-${actorId}`,
      message_id: messageId,
      actor_id: actorId,
      state,
      seen_at: state === "seen" || state === "processing" ? now : null,
      created_at: now,
    },)
    .onConflict((oc,) =>
      // Kysely's onConflict column resolution differs by driver; the `.columns`
      // form is the idiomatic upsert key. When state advances, update both
      // `state` and `seen_at`; on reset, only `state`.
      (oc as any)
        .columns(["message_id", "actor_id",],)
        .doUpdateSet({
          state,
          seen_at: sql`COALESCE(message_seen.seen_at, excluded.seen_at)`,
        },)
    )
    .execute();

  return { ok: true, };
}

/**
 * Delete a seen-state row (reset to unseen).
 * @param db
 * @param messageId
 * @param chatId
 * @param actorId
 * @param userId
 * @param userRole
 * @returns `{ ok: true }` or a `ServiceError`.
 */
export async function deleteMessageSeen(
  db: Kysely<DB>,
  messageId: string,
  chatId: string,
  actorId: string,
  userId: string,
  userRole: string | null,
): Promise<{ ok: true } | ServiceError> {
  const access = await checkChatAccess(db, chatId, userId, userRole,);
  if (!access.ok) { return access.error; }

  const messageError = await requireMessageInChat(db, messageId, chatId,);
  if (messageError) { return messageError; }

  if (!(await mayActForActor(db, chatId, actorId, userId, userRole,))) {
    return { code: "forbidden", message: "Cannot act for this actor", };
  }

  await db
    .deleteFrom("message_seen",)
    .where("message_id", "=", messageId,)
    .where("actor_id", "=", actorId,)
    .execute();

  return { ok: true, };
}

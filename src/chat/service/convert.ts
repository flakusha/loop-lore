// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Convert a solo (direct) chat into a group chat in place. The chat type
 * flips to `group` and every non-user actor that has already spoken in the
 * chat is promoted to a participant, so the group roster covers the cast.
 * Messages, assets and branches are untouched.
 */
import type { Kysely, } from "kysely";
import { ActorType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { withTransaction, } from "../../db/transaction";
import { checkChatSettingsAccess, } from "./access";
import type { ServiceError, } from "./types";

/** Result of converting a chat to a group chat. */
export type ConvertChatToGroupResult =
  | ServiceError
  | { ok: true; chatId: string; addedParticipantIds: string[] };

/**
 * Convert one direct chat to a group chat.
 *
 * Authorization reuses the settings-access guard (chat creator, Owner, GM or
 * `admin.chat`) - the same rule destructive chat operations use.
 * @param database
 * @param chatId
 * @param requesterId
 * @param userRole
 * @returns The converted chat id plus the promoted participant ids, or a ServiceError
 */
export async function convertChatToGroup(
  database: Kysely<DB>,
  chatId: string,
  requesterId: string,
  userRole: string | null | undefined,
): Promise<ConvertChatToGroupResult> {
  const access = await checkChatSettingsAccess(database, chatId, requesterId, userRole,);
  if (!access.ok) { return access.error; }

  return withTransaction(database, async (trx,) => {
    const chat = await trx
      .selectFrom("chats",)
      .select(["id", "type",],)
      .where("id", "=", chatId,)
      .executeTakeFirst();

    if (!chat) { return { code: "not_found", message: "Chat not found", } as const; }
    if (chat.type === "group") {
      return { code: "conflict", message: "Chat is already a group chat", } as const;
    }

    await trx.updateTable("chats",).set({ type: "group", },).where("id", "=", chatId,).execute();

    const existing = await trx
      .selectFrom("chat_participants",)
      .select("actor_id",)
      .where("chat_id", "=", chatId,)
      .execute();

    const participantIds = new Set(existing.map((row,) => row.actor_id),);

    // Every actor that has spoken in the chat (users excluded) joins the
    // roster; existing participant rows are kept untouched.
    const speakers = await trx
      .selectFrom("messages",)
      .innerJoin("actors", "actors.id", "messages.actor_id",)
      .select("messages.actor_id as actorId",)
      .distinct()
      .where("messages.chat_id", "=", chatId,)
      .where("actors.actor_type", "!=", ActorType.User,)
      .execute();

    const addedParticipantIds: string[] = [];
    for (const { actorId, } of speakers) {
      if (participantIds.has(actorId,)) { continue; }

      await trx
        .insertInto("chat_participants",)
        .values({ chat_id: chatId, actor_id: actorId, role_in_chat: "member", },)
        .onConflict((oc,) => oc.doNothing())
        .execute();

      addedParticipantIds.push(actorId,);
    }

    return { ok: true as const, chatId, addedParticipantIds, };
  },);
}

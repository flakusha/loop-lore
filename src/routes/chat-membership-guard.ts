// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import { isChatOwner, } from "../chat/service";
import type { DB, } from "../db/schema";
import { can, } from "../users/permissions";

/**
 * Membership gate for chat write handlers. Callers must run `checkChatAccess`
 * first so chat existence, moderation bans and 403 shapes stay intact.
 * @returns `{ ok: true }` for owners, participants, or admin.chat holders;
 *   otherwise the not_found chat error.
 */
export async function checkChatMembership(
  database: Kysely<DB>,
  chatId: string,
  userId: string,
  userRole: string | null | undefined,
): Promise<{ ok: true } | { ok: false; error: { code: "not_found"; message: "Chat not found" } }> {
  if (can(userRole, "admin.chat",)) { return { ok: true, }; }
  if (await isChatOwner(database, chatId, userId,)) { return { ok: true, }; }

  const participant = await database
    .selectFrom("chat_participants",)
    .select("actor_id",)
    .where("chat_id", "=", chatId,)
    .where("actor_id", "=", userId,)
    .executeTakeFirst();

  if (participant) { return { ok: true, }; }
  return { ok: false, error: { code: "not_found", message: "Chat not found", }, };
}

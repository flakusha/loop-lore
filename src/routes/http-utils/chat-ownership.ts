// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { isChatOwner, } from "../../chat/service";
import type { Db, } from "../../db";
import { can, } from "../../users/permissions";

/**
 * Chat ownership (owners set) or admin check; returns true when allowed.
 * Routes stay thin: existence + admin shape here, ownership in the service.
 * @param database
 * @param chatId
 * @param userId
 * @param userRole
 */
export async function checkChatOwnership(
  database: Db,
  chatId: string,
  userId: string | null,
  userRole: string | null,
): Promise<boolean> {
  if (userId === null) { return can(userRole, "admin.chat",); }
  const chat = await database
    .selectFrom("chats",)
    .select(["id",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  return !!chat && ((await isChatOwner(database, chatId, userId,)) || can(userRole, "admin.chat",));
}

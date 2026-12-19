// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import { isChatManager, } from "../../chat/service";
import type { DB, } from "../../db/schema";
import { notFoundResponse, } from "../http-utils";

/**
 * Shared chats-route guard: denies the request unless the user is the chat's
 * owner or holds the admin.chat permission. The authority itself is
 * {@link isChatManager}, which the assistant impersonation leg shares.
 * @param database - typed Kysely instance
 * @param chatId - chat id from the route params
 * @param userId - authenticated user id
 * @param userRole - the caller's role, from the request context
 * @returns a 404 Response when access is denied, null when allowed
 */
export async function requireChatManager(
  database: Kysely<DB>,
  chatId: string,
  userId: string,
  userRole: string | null,
): Promise<Response | null> {
  if (await isChatManager(database, chatId, userId, userRole,)) { return null; }
  return notFoundResponse("Chat not found",);
}

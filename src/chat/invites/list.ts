// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { listInviteRows, } from "./list-core";
import { toRow, } from "./to-row";
import type { ChatInviteRow, } from "./types";

/**
 * List all invites for a chat (including revoked/expired), newest first.
 * @param database
 * @param chatId
 * @returns void
 */
export async function listInvites(
  database: Kysely<DB>,
  chatId: string,
): Promise<ChatInviteRow[]> {
  return Array.from(await listInviteRows(database, "chat_invites", chatId,), (row,) => toRow(row,),);
}

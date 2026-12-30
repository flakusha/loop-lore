// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { type InviteDbRowBase, toInviteBaseRow, } from "./to-row-core";
import type { ChatInviteRow, } from "./types";

/** Map a `chat_invites` DB row to the API row shape. */
export function toRow(row: InviteDbRowBase & { chat_id: string },): ChatInviteRow {
  return { ...toInviteBaseRow(row,), chatId: row.chat_id, };
}

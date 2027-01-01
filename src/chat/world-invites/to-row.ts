// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { type InviteDbRowBase, toInviteBaseRow, } from "../invites/to-row-core";
import type { WorldInviteRow, } from "./types";

/** Map a `world_invites` DB row to the API row shape. */
export function toRow(row: InviteDbRowBase & { world_id: string },): WorldInviteRow {
  return { ...toInviteBaseRow(row,), worldId: row.world_id, };
}

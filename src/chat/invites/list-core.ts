// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/chat/invites/list-core.ts
//
// Shared invite-list query used by both `chat_invites` and `world_invites`.

import type { Kysely, Selectable, } from "kysely";
import type { DB, } from "../../db/schema";

export type ListInviteTable = "chat_invites" | "world_invites";

/**
 * List invite rows for a scope, newest first.
 * @param database
 * @param table
 * @param scopeId
 * @returns void
 */
export async function listInviteRows(
  database: Kysely<DB>,
  table: "chat_invites",
  scopeId: string,
): Promise<Selectable<DB["chat_invites"]>[]>;
/** @param database @param table @param scopeId */
export async function listInviteRows(
  database: Kysely<DB>,
  table: "world_invites",
  scopeId: string,
): Promise<Selectable<DB["world_invites"]>[]>;
/** @param database @param table @param scopeId */
export async function listInviteRows(
  database: Kysely<DB>,
  table: ListInviteTable,
  scopeId: string,
): Promise<Selectable<DB["chat_invites"]>[] | Selectable<DB["world_invites"]>[]> {
  if (table === "chat_invites") {
    return await database
      .selectFrom("chat_invites",)
      .selectAll()
      .where("chat_id", "=", scopeId,)
      .orderBy("created_at", "desc",)
      .execute();
  }

  return await database
    .selectFrom("world_invites",)
    .selectAll()
    .where("world_id", "=", scopeId,)
    .orderBy("created_at", "desc",)
    .execute();
}

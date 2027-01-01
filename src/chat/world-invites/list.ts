// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { listInviteRows, } from "../invites/list-core";
import { toRow, } from "./to-row";
import type { WorldInviteRow, } from "./types";

/**
 * List all invites for a world (including revoked/expired), newest first.
 * @param database
 * @param worldId
 * @returns void
 */
export async function listWorldInvites(
  database: Kysely<DB>,
  worldId: string,
): Promise<WorldInviteRow[]> {
  return Array.from(await listInviteRows(database, "world_invites", worldId,), (row,) => toRow(row,),);
}

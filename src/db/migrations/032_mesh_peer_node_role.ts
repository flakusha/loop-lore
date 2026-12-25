// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 032_mesh_peer_node_role — persist the advertised role of a mesh peer.
 *
 * Relay forwarding needs to distinguish a peer that can execute a workload
 * from one that can only route it. The role is learned from the peer's
 * `/api/instance-state` advertisement; the default `instance` keeps rows
 * written before relay support identical to their previous meaning.
 */
import { type Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("mesh_peers",)
    .addColumn("node_role", "text", (col,) => col.defaultTo("instance",).notNull(),)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("mesh_peers",)
    .dropColumn("node_role",)
    .execute();
}

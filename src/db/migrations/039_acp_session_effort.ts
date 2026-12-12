// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 039_acp_session_effort — persist the inbound ACP session's reasoning-effort
 * selection. The agent server already reads/writes `effort_id`; existing rows
 * keep no selection (the default).
 */
import { type Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("acp_sessions",)
    .addColumn("effort_id", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("acp_sessions",)
    .dropColumn("effort_id",)
    .execute();
}

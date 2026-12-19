// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 040_harness_run_join_keys — join keys for the harness run/call DB mirror.
 *
 * The exec log carries profile/acp_session_id/turn_id but the DB rows could
 * not be joined back to the chat or actor that produced them. Adds the join
 * keys; existing rows keep NULLs.
 */
import { type Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema.alterTable("harness_runs",).addColumn("profile", "text",).execute();
  await database.schema.alterTable("harness_runs",).addColumn("acp_session_id", "text",).execute();
  await database.schema.alterTable("harness_runs",).addColumn("chat_id", "text",).execute();
  await database.schema.alterTable("harness_runs",).addColumn("actor_id", "text",).execute();

  await database.schema.alterTable("harness_calls",).addColumn("profile", "text",).execute();
  await database.schema.alterTable("harness_calls",).addColumn("acp_session_id", "text",).execute();
  await database.schema.alterTable("harness_calls",).addColumn("chat_id", "text",).execute();
  await database.schema.alterTable("harness_calls",).addColumn("actor_id", "text",).execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.alterTable("harness_calls",).dropColumn("actor_id",).execute();
  await database.schema.alterTable("harness_calls",).dropColumn("chat_id",).execute();
  await database.schema.alterTable("harness_calls",).dropColumn("acp_session_id",).execute();
  await database.schema.alterTable("harness_calls",).dropColumn("profile",).execute();

  await database.schema.alterTable("harness_runs",).dropColumn("actor_id",).execute();
  await database.schema.alterTable("harness_runs",).dropColumn("chat_id",).execute();
  await database.schema.alterTable("harness_runs",).dropColumn("acp_session_id",).execute();
  await database.schema.alterTable("harness_runs",).dropColumn("profile",).execute();
}

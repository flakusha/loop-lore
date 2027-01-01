// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 050_harness_queue_persona — carry the requested persona reference on a
 * queued harness turn. Nullable: a row without one dispatches exactly the
 * operator prompt, and the voice is resolved live at dispatch time (a persona
 * edited between enqueue and claim is reflected) instead of being folded into
 * the persisted prompt at enqueue.
 */
import { type Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("harness_queue_turns",)
    .addColumn("persona_id", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("harness_queue_turns",)
    .dropColumn("persona_id",)
    .execute();
}

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat migration carry: chat pins + VN choice history.
 *
 * Copies `chat_pins` and `vn_choices` rows from the source chat to the
 * migrated chat.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";

/** Rows per multi-row insert; matches the repo's 500-row batch policy. */
const CARRY_INSERT_CHUNK = 500;

// ── Carry chat pins + VN choice history ────────────────────────

/**
 * Carry chat pins + VN choice history.
 * @param database
 * @param sourceChatId
 * @param newChatId
 * @returns {Promise<void>}
 */
export async function carryPins(
  database: Kysely<DB>,
  sourceChatId: string,
  newChatId: string,
): Promise<void> {
  const pins = await database
    .selectFrom("chat_pins",)
    .selectAll()
    .where("chat_id", "=", sourceChatId,)
    .execute();

  const pinRows = pins.map((p,) => ({
    id: crypto.randomUUID(),
    chat_id: newChatId,
    message_id: p.message_id,
    pinned_by: p.pinned_by,
    pinned_at: p.pinned_at,
  }));

  for (let i = 0; i < pinRows.length; i += CARRY_INSERT_CHUNK) {
    await database
      .insertInto("chat_pins",)
      .values(pinRows.slice(i, i + CARRY_INSERT_CHUNK,),)
      .execute();
  }

  const choices = await database
    .selectFrom("vn_choices",)
    .selectAll()
    .where("chat_id", "=", sourceChatId,)
    .execute();

  const choiceRows = choices.map((c,) => ({
    id: crypto.randomUUID(),
    chat_id: newChatId,
    scene_index: c.scene_index,
    label: c.label,
    description: c.description,
    consequences: c.consequences,
    relationship_impact: c.relationship_impact,
    mood_impact: c.mood_impact,
    unlock_conditions: c.unlock_conditions,
    status: c.status,
    selected_at: c.selected_at,
    created_at: c.created_at,
  }));

  for (let i = 0; i < choiceRows.length; i += CARRY_INSERT_CHUNK) {
    await database
      .insertInto("vn_choices",)
      .values(choiceRows.slice(i, i + CARRY_INSERT_CHUNK,),)
      .execute();
  }
}

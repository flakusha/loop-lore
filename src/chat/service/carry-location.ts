// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat migration carry: location context.
 *
 * Copies the source chat's `chat_sections` (location-tagged journey sections)
 * into the migrated chat and re-points carried messages' `section_id` to the
 * new section ids, so travel history survives a template migration.
 */
import { type Kysely, sql, } from "kysely";
import type { DB, } from "../../db/schema";
import { getLogger, } from "../../logger";
import { recordCarriage, } from "./carriage";

/** Rows per multi-row insert; matches the repo's 500-row batch policy. */
const CARRY_INSERT_CHUNK = 500;

// ── Carry location context ────────────────────────────────────

/**
 * Carry location context: chat_sections + message section links.
 * Runs after carryHistory so the section remap reaches carried messages.
 * @param database
 * @param sourceChatId
 * @param newChatId
 * @returns {Promise<void>}
 */
export async function carryLocation(
  database: Kysely<DB>,
  sourceChatId: string,
  newChatId: string,
): Promise<void> {
  const sections = await database
    .selectFrom("chat_sections",)
    .selectAll()
    .where("chat_id", "=", sourceChatId,)
    .orderBy("sort_index", "asc",)
    .execute();

  const sectionIdRemap = new Map<string, string>();
  const sectionRows = sections.map((section,) => {
    const newId = crypto.randomUUID();
    sectionIdRemap.set(section.id, newId,);

    return {
      id: newId,
      chat_id: newChatId,
      label: section.label,
      description: section.description,
      location_id: section.location_id,
      sort_index: section.sort_index,
      created_at: section.created_at,
      updated_at: section.updated_at,
    };
  },);

  for (let i = 0; i < sectionRows.length; i += CARRY_INSERT_CHUNK) {
    await database
      .insertInto("chat_sections",)
      .values(sectionRows.slice(i, i + CARRY_INSERT_CHUNK,),)
      .execute();
  }

  // Re-point carried messages' section links to the copied sections.
  if (sectionIdRemap.size > 0) {
    const cases = sql.join(
      [...sectionIdRemap,].map(([oldSectionId, newSectionId,],) => sql`when ${oldSectionId} then ${newSectionId}`),
      sql` `,
    );

    await database
      .updateTable("messages",)
      .set({ section_id: sql`case section_id ${cases} end`, },)
      .where("chat_id", "=", newChatId,)
      .where("section_id", "in", [...sectionIdRemap.keys(),],)
      .execute();
  }

  // Carriage record: section-boundary evidence of the carried journey
  // context. Best-effort — a carriage insert failure must not break the
  // location carry itself.
  try {
    await recordCarriage(database, {
      chatId: newChatId,
      sourceChatId,
      scope: "section",
      payload: { sectionsCarried: sections.length, },
    },);
  } catch (error: unknown) {
    getLogger()
      .child({ module: "chat.carry-location", },)
      .warn("carriage record failed", { sourceChatId, newChatId, error: String(error,), },);
  }
}

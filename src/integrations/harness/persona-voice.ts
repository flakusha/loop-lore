// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * persona-voice.ts - render a persona voice into a harness prompt.
 *
 * A persona is the identity a user adopts in a chat; its voice-bearing fields
 * are `name`, `title` and `description` (the generation tuning columns are not
 * voice). This module renders ONE delimited block and resolves it for its
 * owner. It deliberately does not use `convertPersonaToCharacter`: conversion
 * inserts a new actor on every call, while a harness turn only needs text.
 *
 * The block is plain text with bracket delimiters (not XML) so a persona
 * description containing angle brackets cannot forge a prompt section.
 */
import { type Kysely, } from "kysely";
import { type DB, } from "../../db/schema";

/** The persona voice-bearing fields; generation tuning is not voice. */
export interface PersonaVoiceFields {
  name: string;
  title?: string | null;
  description?: string | null;
}

/**
 * Render one delimited persona voice block.
 * @param persona - the persona name plus its optional voice fields
 * @returns the block, or `""` when the persona carries no voice text
 */
export function renderPersonaVoice(persona: PersonaVoiceFields,): string {
  const name = persona.name.trim();
  const lines: string[] = [];
  const title = persona.title?.trim();
  const description = persona.description?.trim();
  if (title) { lines.push(`Title: ${title}`,); }
  if (description) { lines.push(description,); }
  if (name === "" || lines.length === 0) { return ""; }
  return [`[persona voice: ${name}]`, ...lines, "[/persona voice]",].join("\n",);
}

/** A rendered voice, or why the reference could not be resolved. */
export type PersonaVoiceResolution =
  | { ok: true; block: string }
  | { ok: false; message: string };

/**
 * Resolve a persona owned by `userId` and render its voice.
 * @param database - the database holding the persona
 * @param personaId - the persona reference carried by the turn
 * @param userId - the requesting user; another user persona reads unknown
 * @returns the rendered block (empty when the persona has no voice text)
 */
export async function resolvePersonaVoice(
  database: Kysely<DB>,
  personaId: string,
  userId: string | null,
): Promise<PersonaVoiceResolution> {
  if (userId === null) {
    return { ok: false, message: `persona "${personaId}" needs an authenticated user`, };
  }

  const persona = await database
    .selectFrom("personas",)
    .select(["name", "title", "description",],)
    .where("id", "=", personaId,)
    .where("user_id", "=", userId,)
    .executeTakeFirst();

  if (!persona) {
    // Same answer for a missing id and another user persona: never leak
    // ownership through the error text.
    return { ok: false, message: `persona "${personaId}" is unknown for the requesting user`, };
  }

  return { ok: true, block: renderPersonaVoice(persona,), };
}

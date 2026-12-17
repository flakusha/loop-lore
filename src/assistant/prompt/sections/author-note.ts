// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Author's Note section - injects a persistent instruction into the prompt
 * context. Precedence: the per-chat override (`chats.author_note`) beats the
 * actor's `post_history_instructions`; a blank/absent chat note falls back to
 * the actor field, and when both are empty the section is skipped.
 *
 * Placement: injected after character header, before messages (system role).
 *
 * XML-delimited to prevent prompt injection via the wrapped content.
 */
import { wrapSection, } from "../../xml-utils";
import type { SectionBuilder, } from "../types";

/**
 * Resolve the note this section renders: chat override > actor > none.
 * @param ctx
 * @returns {string | null}
 */
export function effectiveAuthorNote(
  ctx: {
    chat: { author_note?: string | null };
    actor: { post_history_instructions: string | null };
  },
): string | null {
  const chatNote = ctx.chat.author_note;
  if (chatNote && chatNote.trim().length > 0) { return chatNote; }
  return ctx.actor.post_history_instructions;
}

export const authorNoteSection: SectionBuilder = {
  name: "author-note",
  enabled: (ctx,) => {
    const note = effectiveAuthorNote(ctx,);
    return !!note && note.trim().length > 0;
  },
  build: async (ctx,) => {
    const note = effectiveAuthorNote(ctx,)!;
    const wrappedNote = wrapSection("author_note", note,);
    return [{ role: "system", content: wrappedNote, },];
  },
};

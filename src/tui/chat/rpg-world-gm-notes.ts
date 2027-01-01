// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * GM-notes verbs for the RPG-world commands (`/gm-notes shadow|white`),
 * moved verbatim out of `rpg-world-commands.ts` so the dispatcher stays
 * under the size budget. Called from `dispatchRpgWorldCommand`; no import
 * cycle (this module never imports it).
 */
import {
  createShadowNote,
  createWhiteNote,
  deleteShadowNote,
  deleteWhiteNote,
  listShadowNotes,
  listWhiteNotes,
  revealShadowNote,
} from "../rpg-world-api";
import { field, hasConfirm, numberedRows, report, } from "./rpg-world-commands-format";
import type { ChatHost, } from "./types";

/**
 * Handle the `/gm-notes` verb.
 * @param host - chat widget host (chat id, token, transcript sinks)
 * @param parts - whitespace-split input tokens
 * @param name - the slash verb (without the leading `/`)
 * @returns true when the verb was this command
 */
export async function dispatchGmNotesCommand(
  host: ChatHost,
  parts: string[],
  name: string,
): Promise<boolean> {
  if (name !== "gm-notes") { return false; }

  const token = host.sessionToken;
  const chatId = host.chatId;
  if (chatId === null) {
    host.showError("No active chat — /gm-notes needs a chat context.",);
    return true;
  }

  const rest = parts.slice(1,);

  if (name === "gm-notes") {
    const kind = rest[0];
    if (kind !== "shadow" && kind !== "white") {
      host.showError("Usage: /gm-notes shadow|white [add <type> <content…>|delete <id> confirm|reveal <id>]",);
      return true;
    }

    const action = rest[1];
    if (action === undefined) {
      const result = kind === "shadow"
        ? await listShadowNotes({ chatId, sessionToken: token, },)
        : await listWhiteNotes({ chatId, sessionToken: token, },);

      report(
        host,
        result,
        (rows,) =>
          numberedRows(
            rows,
            kind === "shadow" ? "No shadow notes." : "No whitenotes.",
            (r,) => `${field(r, "id",)} ${field(r, "type",)} ${field(r, "content",)}`,
          ),
      );

      return true;
    }

    if (action === "add") {
      const type = rest[2];
      const content = rest.slice(3,).join(" ",);
      if (!type || !content) {
        host.showError(
          kind === "shadow"
            ? "Usage: /gm-notes shadow add <type> <content…> (type: foreshadowing|consequence|hidden_fact|player_motivation|world_secret|narrative_hook)"
            : "Usage: /gm-notes white add <type> <content…> (type: narrative_direction|character_motivation|plot_thread|tone|pacing|theme|character_context|world_state)",
        );

        return true;
      }

      const result = kind === "shadow"
        ? await createShadowNote({ chatId, body: { type, content, }, sessionToken: token, },)
        : await createWhiteNote({ chatId, body: { type, content, }, sessionToken: token, },);

      report(
        host,
        result,
        (data,) => `${kind === "shadow" ? "Shadow note" : "Whitenote"} ${field(data, "id",)} created.`,
      );

      return true;
    }

    if (action === "delete") {
      const noteId = rest[2];
      if (!noteId || !hasConfirm(rest,)) {
        host.showError("Usage: /gm-notes shadow|white delete <id> confirm",);
        return true;
      }

      const result = kind === "shadow"
        ? await deleteShadowNote({ chatId, noteId, sessionToken: token, },)
        : await deleteWhiteNote({ chatId, noteId, sessionToken: token, },);

      report(host, result, () => `${kind === "shadow" ? "Shadow note" : "Whitenote"} ${noteId} deleted.`,);
      return true;
    }

    if (action === "reveal") {
      const noteId = rest[2];
      if (kind !== "shadow" || !noteId) {
        host.showError("Usage: /gm-notes shadow reveal <id>",);
        return true;
      }

      const result = await revealShadowNote({ chatId, noteId, sessionToken: token, },);
      report(host, result, () => `Shadow note ${noteId} revealed.`,);
      return true;
    }

    host.showError("Usage: /gm-notes shadow|white [add|delete <id> confirm|reveal <id>]",);
    return true;
  }

  return true;
}

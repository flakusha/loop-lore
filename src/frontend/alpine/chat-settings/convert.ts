// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Convert the active solo chat into a group chat (owner-only, irreversible).
 *
 * Backend contract: POST /api/v1/chats/:id/convert-to-group
 *   200 `{ ok, chatId, addedParticipantIds }`
 *   403 non-owner, 404 unknown chat, 409 already a group chat
 *
 * The chat list and participant list are reloaded on success so the modal
 * reflects the new chat type and roster without a page refresh.
 */
import { can, } from "../../../users/permissions";
import { safeResponseJson, } from "../../../utils";
import { apiFetch, } from "../htmx";
import { log as rootLog, } from "../logger";
import type { ChatState, } from "../types";

const log = rootLog.child({ module: "chat-settings-convert", },);

/** Read the API error envelope, falling back to the HTTP status. */
async function errorMessage(res: Response,): Promise<string> {
  let message = `HTTP ${res.status}`;
  try {
    // API error envelope: { error, code, meta } (jsonError/jsonValidationError).
    const body = (await safeResponseJson(res,)) as { error?: string } | null;
    if (body?.error) { message = body.error; }
  } catch { /* non-JSON error body - keep the generic message */ }

  return message;
}

/**
 * `loadChats` refreshes the list only; re-point the chat store at the
 * refreshed row so the modal (chat type, group-only UI) reacts immediately.
 */
function syncCurrentChat(host: Pick<ChatState, "activeChat" | "chats">,): void {
  const chat = host.chats?.find((c,) => c.id === host.activeChat);
  if (!chat) { return; }

  try {
    Alpine.store("chat",).currentChat = chat;
  } catch {
    /* store not ready */
  }
}

/** Chat type conversion actions for the chat settings modal. */
export const convertActions: Partial<ChatState> & ThisType<ChatState> = {
  async convertChatToGroup() {
    if (!this.activeChat) { return; }
    if (
      !confirm(
        "Convert this solo chat into a group chat? The chat type cannot be reverted, though its history is kept.",
      )
    ) {
      return;
    }

    try {
      const res = await apiFetch(`/api/v1/chats/${this.activeChat}/convert-to-group`, { method: "POST", },);

      if (!res.ok) {
        this.$dispatch("show-toast", { type: "error", message: await errorMessage(res,), },);
        return;
      }

      this.$dispatch("show-toast", { type: "success", message: "Chat converted to a group chat", },);
      await this.loadChats?.();
      await this.loadChatParticipants?.();
      syncCurrentChat(this,);
    } catch (err) {
      log.warn("convert to group failed", {
        chatId: this.activeChat,
        error: err instanceof Error ? err.message : String(err,),
      },);

      this.$dispatch("show-toast", { type: "error", message: "Could not convert the chat", },);
    }
  },

  /**
   * Predicate mirroring the backend guard (`checkChatSettingsAccess`): the
   * chat must still be solo, and the user must be an admin, a listed owner,
   * the chat creator, or a GM participant.
   */
  canConvertChatToGroup(): boolean {
    if (this.currentChat?.type !== "direct") { return false; }
    if (can(this.userRole, "admin.chat",)) { return true; }

    const userId = typeof globalThis.__USER_ID === "string" ? globalThis.__USER_ID : null;
    if (!userId) { return false; }

    if (this._owners?.includes(userId,)) { return true; }
    if (this.currentChat?.created_by === userId) { return true; }

    return (this._chatParticipants ?? []).some((p,) => p.actor_id === userId && p.role_in_chat === "gm");
  },
};

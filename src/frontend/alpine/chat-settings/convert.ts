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
import { safeResponseJson, } from "../../../utils";
import { apiFetch, } from "../htmx";
import { log as rootLog, } from "../logger";
import type { ChatState, } from "../types";

const log = rootLog.child({ module: "chat-settings-convert", },);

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
        let message = `HTTP ${res.status}`;
        try {
          // API error envelope: { error, code, meta } (jsonError/jsonValidationError).
          const body = (await safeResponseJson(res,)) as { error?: string } | null;
          if (body?.error) { message = body.error; }
        } catch { /* non-JSON error body - keep the generic message */ }

        this.$dispatch("show-toast", { type: "error", message, },);
        return;
      }

      this.$dispatch("show-toast", { type: "success", message: "Chat converted to a group chat", },);
      await this.loadChats?.();
      await this.loadChatParticipants?.();
    } catch (err) {
      log.warn("convert to group failed", {
        chatId: this.activeChat,
        error: err instanceof Error ? err.message : String(err,),
      },);

      this.$dispatch("show-toast", { type: "error", message: "Could not convert the chat", },);
    }
  },
};

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * chat-pending-message.ts — composer controls for a parked ask_user question.
 * The SSE handler applies the shared state; answer/edit/remove drive the
 * pending-message route. No client-side pending map: the server owns it.
 */
import { type Static, Type, } from "@sinclair/typebox";
import { t, } from "./i18n";
import { jsonBody, jsonParseOr, } from "./json";
import type { ChatState, } from "./types";
import { parseOr, } from "./validation";

/** Wire shape of `pending_message:changed` and GET /pending-message. */
export const PendingMessageStateSchema = Type.Object({
  chatId: Type.String(),
  pending: Type.Union([
    Type.Null(),
    Type.Object({
      askId: Type.String(),
      question: Type.String(),
      createdAt: Type.String(),
    },),
  ],),
},);

type PendingMessageState = Static<typeof PendingMessageStateSchema>;
const EMPTY_STATE: PendingMessageState = { chatId: "", pending: null, };

/** Chat state methods for the pending-message banner. */
export const chatPendingMessage: Partial<ChatState> & ThisType<ChatState> = {
  /** Apply one SSE control frame (or a GET response body) to chat state. */
  applyPendingMessageState(raw: string,) {
    const state = parseOr(PendingMessageStateSchema, jsonParseOr(raw, null,), EMPTY_STATE,);
    this.pendingMessage = state.pending;
    if (!state.pending) { this.pendingMessageAnswer = ""; }
  },

  /** Re-fetch a parked ask when a chat is activated (page load or switch). */
  async loadPendingMessage(chatId: string,) {
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/pending-message`,);
      if (!res.ok) { return; }
      const raw = await res.text();
      // Same stale-chat guard as the SSE handlers: a fetch that resolves after
      // the user switches must not paint the previous chat's banner.
      if (this.activeChat !== chatId) { return; }
      this.applyPendingMessageState(raw,);
    } catch {
      // Non-critical boot load; the SSE control frame still applies.
    }
  },

  /** Answer the parked question through the real generation follow-up path. */
  async answerPendingMessage() {
    const chatId = this.activeChat;
    if (!chatId || !this.pendingMessage) { return; }
    const answer = (this.pendingMessageAnswer ?? "").trim();
    if (!answer) {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.pendingMessageFailed",), },);
      return;
    }

    try {
      const res = await apiFetch(
        `/api/v1/chats/${chatId}/pending-message/answer`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ answer, },),
        } as Parameters<typeof apiFetch>[1],
      );

      if (!res.ok) { throw new Error("pending-message answer refused",); }
      this.pendingMessage = null;
      this.pendingMessageAnswer = "";
      this.$dispatch?.("show-toast", { type: "success", message: t("toasts.pendingMessageAnswered",), },);
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.pendingMessageFailed",), },);
    }
  },

  /** Copy the parked question into the composer for editing. */
  editPendingMessage() {
    const input = this.$refs?.messageInput as HTMLTextAreaElement | undefined;
    const question = this.pendingMessage?.question;
    if (!input || !question) { return; }
    input.value = question;
    this.autoResize?.(input,);
    input.focus();
  },

  /** Dismiss the parked question without answering it. */
  async removePendingMessage() {
    const chatId = this.activeChat;
    if (!chatId || !this.pendingMessage) { return; }

    try {
      const res = await apiFetch(
        `/api/v1/chats/${chatId}/pending-message`,
        {
          method: "DELETE",
        } as Parameters<typeof apiFetch>[1],
      );

      if (!res.ok) { throw new Error("pending-message dismiss refused",); }
      this.pendingMessage = null;
      this.pendingMessageAnswer = "";
      this.$dispatch?.("show-toast", { type: "success", message: t("toasts.pendingMessageRemoved",), },);
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.pendingMessageFailed",), },);
    }
  },
};

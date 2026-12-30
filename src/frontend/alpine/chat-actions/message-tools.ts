// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
import { getThrownErrorMessage, } from "../../fe-fetch";
import { requireActiveChat, } from "../chat-guards";
import { apiFetch, } from "../htmx";
import { t, } from "../i18n";
import { jsonBody, } from "../json";
import { log as rootLog, } from "../logger";
import type { ChatState, } from "../types";

const log = rootLog.child({ module: "chat-actions", },);

export type MessageAiAction = "summarize" | "action-items" | "explain" | "translate";

export const messageTools: Partial<ChatState> & ThisType<ChatState> = {
  /**
   * @param {string} msgId
   * @returns {Promise<void>}
   */
  async forwardMessage(msgId: string,) {
    log.info("forwardMessage", { messageId: msgId, },);
    const sourceChat = this.activeChat;
    if (!sourceChat) {
      this.$dispatch?.("show-toast", { type: "warning", message: t("toasts.noActiveChat",), },);
      return;
    }

    const targetChatId = prompt(t("chats.forwardTargetPrompt",),)?.trim() ?? "";
    if (!targetChatId) { return; }
    try {
      const res = await apiFetch(`/api/v1/chats/${sourceChat}/messages/${msgId}/forward`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ targetChatId, },),
        idempotencyKey: true,
      },);

      const body = await safeResponseJson(res,) as { droppedAttachments?: number };
      if (body === null) { throw new Error("Malformed JSON response",); }
      this.$dispatch?.("show-toast", {
        type: "success",
        message: (body.droppedAttachments ?? 0) > 0
          ? t("toasts.messageForwardedDropped",)
          : t("toasts.messageForwarded",),
      },);
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      if (status === 400) {
        this.$dispatch?.("show-toast", { type: "warning", message: t("toasts.messageForwardEmpty",), },);
      } else {
        this.$dispatch?.("show-toast", {
          type: "error",
          message: status
            ? getThrownErrorMessage(error, t("toasts.failedForwardMessage",),)
            : t("toasts.networkErrorForwarding",),
        },);
      }
    }
  },
  /**
   * @param {string} msgId
   * @param {MessageAiAction} action
   * @param {string} [language] Target language for translate
   * @returns {Promise<void>}
   */
  async runMessageAiAction(msgId: string, action: MessageAiAction, language?: string,) {
    log.info("runMessageAiAction", { messageId: msgId, action, language, },);
    if (!requireActiveChat(this,)) { return; }
    if (action === "translate") {
      const guessed = navigator.language?.split("-",)[0] || "en";
      language = prompt(t("chats.aiTranslatePrompt",), guessed,)?.trim();
      if (!language) { return; }
    }

    try {
      const res = await apiFetch(`/api/v1/chats/${this.activeChat}/messages/${msgId}/ai-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody(language ? { action, language, } : { action, },),
      },);

      const body = await safeResponseJson(res,) as { result?: string };
      if (body === null) { throw new Error("Malformed JSON response",); }
      const result = (body.result ?? "").slice(0, 300,);
      await navigator.clipboard?.writeText(body.result ?? "",).catch(() => undefined);
      this.$dispatch?.("show-toast", {
        type: "info",
        message: result || t("toasts.aiActionEmpty",),
      },);
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      if (status === 503) {
        this.$dispatch?.("show-toast", { type: "info", message: t("toasts.aiActionUnavailable",), },);
      } else {
        this.$dispatch?.("show-toast", {
          type: "error",
          message: status ? t("toasts.failedAiAction",) : t("toasts.networkErrorAiAction",),
        },);
      }
    }
  },
};

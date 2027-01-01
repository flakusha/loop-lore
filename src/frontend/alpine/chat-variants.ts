// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { browserRandomUUIDv7, } from "../browser";
import { requireActiveChat, } from "./chat-guards";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";
import type { ChatState, } from "./types";

const log = rootLog.child({ module: "chat-variants", },);

export const chatVariants: Partial<ChatState> & ThisType<ChatState> = {
  _variantsOpen: false,
  _variantsLoading: false,
  _variantsFor: null as string | null,
  _variants: [] as { id: string; content: string }[],

  /**
   * @param {string} messageId
   * @returns {Promise<void>}
   */
  async openVariants(messageId: string,) {
    log.info("openVariants", { messageId, },);
    this._variantsFor = messageId;
    this._variantsOpen = true;
    this._variantsLoading = true;
    this._variants = [];
    try {
      const res = await apiFetch(`/api/v1/messages/${messageId}/variants`,);
      if (res.ok) {
        const data = await safeResponseJson(res,) as { id: string; content: string }[];
        if (data === null) { throw new Error("Malformed JSON response",); }
        this._variants = Array.isArray(data,) ? data : [];
      } else {
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedSwitchVariant",), },);
        this._variantsOpen = false;
        this._variantsFor = null;
      }
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedSwitchVariant",), },);
      this._variantsOpen = false;
      this._variantsFor = null;
    } finally {
      this._variantsLoading = false;
    }
  },

  /**
   * @returns {void}
   */
  closeVariants() {
    this._variantsOpen = false;
    this._variantsLoading = false;
    this._variantsFor = null;
    this._variants = [];
  },

  // PATCH persists the selection on the parent row (validated against the
  // visible sibling set server-side); apply the returned sibling locally as
  // a preview swap on the originating bubble instead of reloading the list.
  /**
   * @param {string} messageId
   * @param {number} index
   * @returns {Promise<void>}
   */
  async selectVariantByIndex(messageId: string, index: number,) {
    log.info("selectVariantByIndex", { messageId, index, },);
    try {
      const res = await apiFetch(`/api/v1/messages/${messageId}/variant`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ variantIndex: index, },),
      },);

      if (!res.ok) {
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedSwitchVariant",), },);
        return;
      }

      const selected = await safeResponseJson(res,) as { id?: string; content?: string };
      if (selected === null) { throw new Error("Malformed JSON response",); }
      const msg = this.messages.find((m,) => m.id === messageId);
      if (msg && typeof selected.content === "string") {
        msg.content = selected.content;
        // Clamp an out-of-range readback to the legacy default (0).
        msg.variantIndex = msg.totalVariants && (index < 0 || index >= msg.totalVariants) ? 0 : index;
      } else {
        await this.loadMessages();
      }

      this.closeVariants();
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedSwitchVariant",), },);
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async regenerateResponse() {
    log.info("regenerateResponse", { chatId: this.activeChat, },);
    if (!requireActiveChat(this,)) { return; }
    try {
      const response = await apiFetch("/api/v1/generation/regenerate", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ chatId: this.activeChat, },),
      },);

      const data = await safeResponseJson(response,) as any;
      if (data === null) { throw new Error("Malformed JSON response",); }
      if (response.ok && data.ready) {
        this.$dispatch?.("show-toast", { type: "info", message: t("status.regeneratingResponse",), },);
      }
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedRegenerate",), },);
    }
  },

  /**
   * @param {string} messageId
   * @param {string | null} style
   * @returns {Promise<void>}
   */
  async regenerateVariant(messageId: string, style?: string | null,) {
    log.info("regenerateVariant", { messageId, style, },);
    if (!this.activeChat) { return; }
    this.isGenerating = true;
    try {
      const body: Record<string, unknown> = { chatId: this.activeChat, messageId, };
      // Forward the style hint to the backend so the downstream prompt
      // assembly can pick the matching instruction set (BUG-frontend-regeneratevariant-does-not-pass-style-to-api).
      if (style) { body.style = style; }
      const res = await apiFetch("/api/v1/generation/regenerate", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody(body,),
      },);

      if (res.ok) {
        await this.loadMessages();
        this.$dispatch?.("show-toast", { type: "info", message: t("toasts.newVariantGenerated",), },);
      }
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedRegenerateVariant",), },);
    } finally {
      this.isGenerating = false;
    }
  },

  /**
   * @param {string} messageId
   * @param {number} direction
   * @returns {Promise<void>}
   */
  async switchVariant(messageId: string, direction: number,) {
    log.info("switchVariant", { messageId, direction, },);
    const msg = this.messages.find((m,) => m.id === messageId);
    if (!msg?.totalVariants || msg.totalVariants <= 1) { return; }
    const current = msg.variantIndex && msg.variantIndex >= 0 && msg.variantIndex < msg.totalVariants
      ? msg.variantIndex
      : 0;

    const newIdx = (current + direction + msg.totalVariants) % msg.totalVariants;
    await this.selectVariantByIndex(messageId, newIdx,);
  },

  /**
   * @param {string} messageId
   * @returns {Promise<void>}
   */
  async continueMessage(messageId: string,) {
    log.info("continueMessage", { messageId, chatId: this.activeChat, },);
    if (!requireActiveChat(this,)) { return; }
    const msgEl = document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId,)}"]`,);
    const actorId = msgEl?.dataset.actorId ?? "unknown";
    try {
      const response = await apiFetch("/api/v1/generation/continue", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ messageId, chatId: this.activeChat, actorId, },),
      },);

      const data = await safeResponseJson(response,) as any;
      if (data === null) { throw new Error("Malformed JSON response",); }
      if (!response.ok || !data.ok) {
        this.$dispatch?.("show-toast", {
          type: "error",
          message: data.error ?? t("toasts.failedContinueMessage",),
        },);

        return;
      }

      this.continuingMessageId = messageId;
      this.isContinuing = true;
      this.isGenerating = true;

      // Continue only returns attempt metadata; the actual turn is the normal
      // generation route (same re-dispatch pattern as retryFromPoint).
      const body: Record<string, unknown> = {
        chatId: data.chatId ?? this.activeChat,
        parentMessageId: data.messageId ?? messageId,
        actorId: data.actorId ?? actorId,
        idempotencyKey: browserRandomUUIDv7(),
        stream: false,
      };

      if (data.modelId) { body.modelId = data.modelId; }
      if (data.provider) { body.provider = data.provider; }
      if (data.parentAttemptId) { body.parentAttemptId = data.parentAttemptId; }
      if (data.continuationNumber !== undefined) { body.continuationNumber = data.continuationNumber; }
      if (data.partialContent !== undefined) { body.partialContent = data.partialContent; }

      const generated = await apiFetch("/api/v1/generation/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody(body,),
      },);

      if (!generated.ok) {
        this.isContinuing = false;
        this.continuingMessageId = null;
        this.isGenerating = false;
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedContinueMessage",), },);
        return;
      }

      if (msgEl) { msgEl.classList.add("continued",); }
      await this.loadMessages?.();
      this.$dispatch?.("show-toast", { type: "info", message: t("status.continuingMessage",), },);
    } catch {
      this.isContinuing = false;
      this.continuingMessageId = null;
      this.isGenerating = false;
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkErrorContinuingMessage",), },);
    }
  },

  /**
   * @param {string} attemptId
   * @param {number} step
   * @returns {Promise<void>}
   */
  async retryFromPoint(attemptId: string, step: number,) {
    log.info("retryFromPoint", { attemptId, step, chatId: this.activeChat, },);
    if (!requireActiveChat(this,)) { return; }
    try {
      const response = await apiFetch("/api/v1/generation/retry", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ chatId: this.activeChat, attemptId, step, },),
      },);

      const data = await safeResponseJson(response,) as any;
      if (data === null) { throw new Error("Malformed JSON response",); }
      if (!response.ok || !data.ok) {
        this.$dispatch?.("show-toast", { type: "error", message: data.error ?? t("toasts.failedRetry",), },);
        return;
      }

      this.isGenerating = true;

      // A retry is only metadata until the normal generation route is called
      // again. Re-enter dispatch with the resolved step, parent and actor so
      // the click actually restarts the turn instead of just showing a spinner.
      if (data.parentMessageId && data.actorId) {
        const generated = await apiFetch("/api/v1/generation/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            chatId: this.activeChat,
            parentMessageId: data.parentMessageId,
            actorId: data.actorId,
            idempotencyKey: browserRandomUUIDv7(),
            stream: false,
            parentAttemptId: data.attemptId,
            stepIndex: data.resumeFromStep,
            totalSteps: data.totalSteps,
          },),
        },);

        if (!generated.ok) {
          this.isGenerating = false;
          this.$dispatch?.("show-toast", {
            type: "error",
            message: t("toasts.failedRetry",),
          },);

          return;
        }

        await this.loadMessages?.();
      }

      this.$dispatch?.("show-toast", {
        type: "info",
        message: data.resumeFromStep > 0
          ? t("status.resumingFromStep", {
            step: String(data.resumeFromStep + 1,),
            total: String(data.totalSteps,),
          },)
          : t("status.regeneratingResponse",),
      },);
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkErrorDuringRetry",), },);
    }
  },
};

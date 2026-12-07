// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import type { ChatState, Message, } from "./types";

/**
 * Seen-state methods for chat messages.
 *
 * Extracted from chat-messages.ts to keep the main file under the 250L limit.
 */
export const chatSeenMethods: Partial<ChatState> & ThisType<ChatState> = {
  /**
   * @param {string} msgId
   * @returns {Promise<void>}
   */
  async loadMessageSeen(msgId: string,) {
    try {
      const res = await apiFetch(`/api/v1/messages/${msgId}/seen`,);
      if (res.ok) {
        const viewers = await safeResponseJson(res,);
        if (viewers === null) {
          throw new Error("Malformed JSON response",);
        }

        const msg = this.messages.find((m,) => m.id === msgId);
        if (msg) { (msg as Message & { seenState?: unknown }).seenState = viewers; }
      }
    } catch {
      // ignore
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async loadAllSeen() {
    if (!this.activeChat || this.messages.length === 0) { return; }
    const ids = Array.from(this.messages, (m,) => m.id,);
    await Promise.allSettled(Array.from(ids, (id,) => this.loadMessageSeen(id,),),);
  },

  /**
   * @param {string} msgId
   * @param {"seen" | "processing"} state
   * @returns {Promise<void>}
   */
  async markSeen(msgId: string, state: "seen" | "processing" = "seen",) {
    if (!this.activeChat) { return; }
    try {
      // The server derives the actor from the session user (POST handler
      // resolves the user's primary persona via resolvePrimaryActorId).
      // Sending actorId from the client is no longer needed and would be
      // a spoofable trust-boundary inversion — see
      // BUG-chat-seen-currentActorId-never-assigned.
      const res = await apiFetch(`/api/v1/messages/${msgId}/seen`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ state, },),
      },);

      if (res.ok) {
        await this.loadMessageSeen(msgId,);
      }
    } catch {
      // non-critical
    }
  },

  /**
   * @param {string} msgId
   * @param {Event} event
   * @returns {void}
   */
  openSeenPopover(msgId: string, event: Event,) {
    const msg = this.messages.find((m,) => m.id === msgId);
    if (!msg) { return; }
    const seenState =
      (msg as Message & { seenState?: Array<{ actorId: string; state: string; seenAt: string | null }> }).seenState;

    if (!seenState || seenState.length === 0) { return; }
    const target = event.currentTarget as HTMLElement;
    this.$dispatch?.("show-seen-popover", {
      messageId: msgId,
      viewers: seenState,
      target,
    },);
  },

  /**
   * @param {Array<{ actorId: string; state: string; seenAt: string | null }>} seenState
   * @returns {string}
   */
  seenTitle(seenState: Array<{ actorId: string; state: string; seenAt: string | null }>,) {
    const seen = seenState.filter((s,) => s.state === "seen").length;
    const processing = seenState.filter((s,) => s.state === "processing").length;
    const parts = [];
    if (seen > 0) { parts.push(t("chats.seenCount", { count: seen, },),); }
    if (processing > 0) { parts.push(t("chats.processingCount", { count: processing, },),); }
    return parts.join(", ",) || t("chats.noViewers",);
  },

  /**
   * @param {Array<{ actorId: string; state: string; seenAt: string | null }>} seenState
   * @returns {number}
   */
  seenCount(seenState: Array<{ actorId: string; state: string; seenAt: string | null }>,) {
    return seenState.length;
  },

  /**
   * @returns {void}
   */
  initSeenPopover() {
    // One listener per chat instance: re-init aborts the previous signal
    // instead of stacking handlers on the shared document.
    this._seenPopoverController?.abort();
    const controller = new AbortController();
    this._seenPopoverController = controller;
    document.addEventListener("show-seen-popover", (e: Event,) => {
      const detail = (e as CustomEvent).detail;
      // Defensive: dispatch without detail (or with malformed detail) must
      // not throw — it would abort the surrounding Alpine effect and surface
      // as a pageerror in browser tests. BUG-alpine-init-hydration.
      if (!detail) { return; }
      this._seenPopoverViewers = detail.viewers ?? [];
      this._seenPopoverX = detail.target?.getBoundingClientRect?.()?.left ?? 0;
      this._seenPopoverY = (detail.target?.getBoundingClientRect?.()?.bottom ?? 0) + 8;
      this._seenPopoverOpen = true;
    }, { signal: controller.signal, },);
  },

  /**
   * @returns {void}
   */
  startSeenPolling() {
    if (this._seenPollTimer) { return; }
    this._seenPollTimer = setInterval(() => {
      if (this.activeChat && !this.loadingMessages) {
        this.loadAllSeen();
      }
    }, 5000,);
  },

  /**
   * @returns {void}
   */
  stopSeenPolling() {
    if (this._seenPollTimer) {
      clearInterval(this._seenPollTimer,);
      this._seenPollTimer = null;
    }
  },
};

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Chat pins (pin / unpin / list) — panel ─
import { safeResponseJson, } from "../../utils";
import { apiFetch, } from "./htmx";
import { log as rootLog, } from "./logger";
import type { ChatPinRow, ChatState, } from "./types";

const log = rootLog.child({ module: "chat-pins", },);

export const chatPins: Partial<ChatState> & ThisType<ChatState> = {
  _pins: [] as ChatPinRow[],
  _pinsLoading: false,
  _pinsOpen: false,

  /**
   * @returns {void}
   */
  togglePinsPanel() {
    this._pinsOpen = !this._pinsOpen;
    if (this._pinsOpen && this.activeChat) {
      this.loadPins();
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async loadPins() {
    const chatId = this.activeChat;
    if (!chatId) { return; }
    this._pinsLoading = true;
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/pins`,);
      if (res.ok) {
        const body = await safeResponseJson(res,) as Record<string, any>;
        if (body === null) {
          throw new Error("Malformed JSON response",);
        }

        // Stale-response guard: the user switched chats while this fetch was in flight.
        if (this.activeChat !== chatId) { return; }
        this._pins = (body.data as ChatPinRow[]) ?? [];
      }
    } catch (error) {
      if (this.activeChat !== chatId) { return; }
      log.warn("loadPins failed", { error: String(error,), },);
    }

    if (this.activeChat === chatId) { this._pinsLoading = false; }
  },

  /**
   * @param {string} messageId
   * @returns {Promise<void>}
   */
  async pinMessage(messageId: string,) {
    if (!this.activeChat) { return; }
    try {
      const res = await apiFetch(`/api/v1/chats/${this.activeChat}/pins`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        // eslint-disable-next-line no-restricted-syntax
        body: JSON.stringify({ messageId, },),
      },);

      if (res.ok) { await this.loadPins(); }
    } catch (error) {
      log.warn("pinMessage failed", { error: String(error,), },);
    }
  },

  /**
   * @param {string} pinId
   * @returns {Promise<void>}
   */
  async unpinMessage(pinId: string,) {
    if (!this.activeChat) { return; }
    try {
      const res = await apiFetch(`/api/v1/chats/${this.activeChat}/pins/${pinId}`, {
        method: "DELETE",
      },);

      if (res.ok) { await this.loadPins(); }
    } catch (error) {
      log.warn("unpinMessage failed", { error: String(error,), },);
    }
  },

  /**
   * @param {string} messageId
   * @returns {void}
   */
  scrollToPinnedMessage(messageId: string,) {
    const el = document.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(messageId,)}"]`,
    );

    el?.scrollIntoView({ behavior: "smooth", block: "center", },);
  },
};

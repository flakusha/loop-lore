// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { awaitChatStateAction, callChatStateAction, chatStateData, } from "./chat-state-global";
import type { ChatSideChannelsState, SideChannel, } from "./chat-types/side-channels-state";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import type { ChatState, } from "./types";

/**
 * Group-chat side-channels dropdown (C1 — chat-type matrix UI remainder).
 *
 * Lists side-channels of the active group chat (children linked via
 * `parent_chat_id` with no template), creates new ones, and switches the active
 * chat. Backed by `GET/POST /api/v1/chats/:id/side`.
 *
 * Display state (open flag, list, new-name) lives on `$store.ui` because the
 * chat-header dropdown is outside the chatState x-data scope and reads
 * `$store.ui.*`; methods here run on the chatState instance to reach
 * `this.activeChat`.
 */
export const chatSideChannels: Partial<ChatSideChannelsState> & ThisType<ChatState> = {
  get isGroupChat(): boolean {
    return this.currentChat?.type === "group";
  },

  /**
   * @returns {Promise<void>}
   */
  async loadSideChannels() {
    const chatId = this.activeChat;
    if (!chatId || !this.isGroupChat) { return; }
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/side`,);
      if (!res.ok) { return; }
      const body = (await safeResponseJson(res,)) as { sideChannels: SideChannel[] };
      if (body === null) { throw new Error("Malformed JSON response",); }
      // Stale-response guard: the user switched chats while this fetch was in flight.
      if (this.activeChat !== chatId) { return; }
      if (typeof Alpine !== "undefined") {
        try {
          Alpine.store("ui",).sideChannels = body.sideChannels || [];
        } catch {
          /* store not ready */
        }
      }
    } catch {
      /* ignore — dropdown just stays empty */
    }
  },

  /**
   * @param {string} name
   * @returns {Promise<void>}
   */
  async createSideChannel(name: string,) {
    const chatId = this.activeChat;
    if (!chatId || !name.trim()) { return; }
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/side`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ name: name.trim(), },),
      },);

      if (this.activeChat !== chatId) { return; }

      if (res.ok) {
        const created = (await safeResponseJson(res,)) as { id: string };
        if (created === null) { throw new Error("Malformed JSON response",); }
        if (this.activeChat !== chatId) { return; }
        if (typeof Alpine !== "undefined") {
          try {
            Alpine.store("ui",).newSideChannelName = "";
          } catch {
            /* store not ready */
          }
        }

        await this.loadSideChannels();
        if (this.activeChat !== chatId) { return; }
        await this.switchSideChannel(created.id,);
        this.$dispatch?.("show-toast", { type: "success", message: t("sideChannels.created",), },);
      } else {
        this.$dispatch?.("show-toast", { type: "error", message: t("sideChannels.failedCreate",), },);
      }
    } catch {
      if (this.activeChat !== chatId) { return; }
      this.$dispatch?.("show-toast", { type: "error", message: t("sideChannels.failedCreate",), },);
    }
  },

  /**
   * @param {string} chatId
   * @returns {Promise<void>}
   */
  async switchSideChannel(chatId: string,) {
    if (typeof Alpine !== "undefined") {
      try {
        Alpine.store("ui",).showSideChannels = false;
      } catch {
        /* store not ready */
      }
    }

    // selectChat lives on the shared chat state (chatWorld) and loads the
    // full chat (messages, sections, mood, participants, turn order).
    // .call(this) preserves the Alpine instance as `this` — a bare fn() call
    // loses it, breaking selectChat's `this.chats` access.
    const fn = (this as unknown as Record<string, unknown>).selectChat as
      | ((chatId: string,) => Promise<void>)
      | undefined;

    if (typeof fn === "function") { await fn.call(this, chatId,); }
  },

  /**
   * @returns {void}
   */
  toggleSideChannels() {
    if (typeof Alpine === "undefined") {
      return;
    }

    try {
      Alpine.store("ui",).showSideChannels = !Alpine.store("ui",).showSideChannels;
    } catch {
      /* store not ready */
      return;
    }

    if (Alpine.store("ui",).showSideChannels) { this.loadSideChannels(); }
  },
};

// Expose global helpers for the chat-header side-channels button (the header
// lives outside the chatState x-data scope). See chat-state-global.ts.
const g = globalThis as Record<string, unknown>;
g.toggleSideChannels = function() {
  callChatStateAction("toggleSideChannels",);
};

g.switchSideChannel = async function(chatId: string,) {
  await awaitChatStateAction("switchSideChannel", chatId,);
};

g.createSideChannel = async function() {
  // Reading $store.ui requires a booted Alpine; the original inline version
  // only reached this read inside the scope guard, so keep it guarded.
  if (!chatStateData()) { return; }
  const name = (Alpine.store("ui",).newSideChannelName as string) ?? "";
  await callChatStateAction("createSideChannel", name,);
};

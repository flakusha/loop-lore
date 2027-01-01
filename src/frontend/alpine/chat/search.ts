// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
import { apiFetch, } from "../htmx";
import { t, } from "../i18n";
import { getLogger, } from "../logger";
import type { ChatState, } from "../types";

/** Chat search discovery + joinable-chat discovery/join + chat getters. */
export const chatSearch: Partial<ChatState> & ThisType<ChatState> = {
  /**
   * @param {string} q
   * @returns {Promise<void>}
   */
  async searchChats(q: string,) {
    const query = (q || "").trim();
    if (!query) {
      this._searchResults = [];
      return;
    }

    try {
      const res = await apiFetch(`/api/v1/search?q=${encodeURIComponent(query,)}&limit=50`,);
      if (!res.ok) {
        this._searchResults = [];
        return;
      }

      const parsed = await safeResponseJson(res,) as any;
      if (parsed === null) { throw new Error("Malformed JSON response",); }
      const body = parsed as {
        chats?: { chatId: string; chatName: string; characterName: string; characterAvatar: string | null }[];
      };

      this._searchResults = Array.from(body.chats ?? [], (r,) => ({
        chatId: r.chatId,
        chatName: r.chatName,
        characterName: r.characterName,
        characterAvatar: r.characterAvatar ?? null,
      }),);
    } catch (error) {
      getLogger().error("Failed to search chats", error instanceof Error ? error : new Error(String(error,),), {},);
      this._searchResults = [];
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async loadJoinableChats() {
    try {
      const res = await apiFetch("/api/v1/chats/joinable",);
      if (!res.ok) { return; }
      const body = await safeResponseJson(res,) as any;
      if (body === null) { throw new Error("Malformed JSON response",); }
      const data = Array.isArray(body,)
        ? body
        : (body as {
          data?: { chatId: string; chatName: string; participantCount: number; lastActiveAt: string | null }[];
        }).data ?? [];

      this._joinableChats = Array.from(data, (r,) => ({
        chatId: r.chatId as string,
        chatName: r.chatName as string,
        participantCount: (r.participantCount as number) ?? 0,
        lastActiveAt: (r.lastActiveAt as string | null) ?? null,
      }),);
    } catch (error) {
      const status = error instanceof Error && "status" in error ? error.status : undefined;
      if (status === 429) {
        this._joinableChats = [];
        return;
      }

      getLogger().error(
        "Failed to load joinable chats",
        error instanceof Error ? error : new Error(String(error,),),
        {},
      );

      this._joinableChats = [];
    }
  },

  /**
   * @param {string} chatId
   * @throws {Error}
   * @returns {Promise<void>}
   */
  async joinChat(chatId: string,) {
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/join`, { method: "POST", },);
      if (!res.ok) {
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.couldNotJoinChat",), },);
        return;
      }

      // Refresh the joinable list + local chat list after joining.
      const joinReload = await Promise.allSettled([this.loadJoinableChats(), this.loadChats?.(),],);
      if (joinReload.some((r,) => r.status === "rejected")) { throw new Error("join reload failed",); }
      this.$dispatch?.("show-toast", { type: "info", message: t("toasts.joinedChat",), },);
    } catch (error) {
      getLogger().error("Failed to join chat", error instanceof Error ? error : new Error(String(error,),), {},);
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedJoinChat",), },);
    }
  },
};

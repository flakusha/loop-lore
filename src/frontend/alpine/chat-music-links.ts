// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Chat music links (list / add / delete) — panel ─
import { safeResponseJson, } from "../../utils";
import type { ChatMusicLinksState, MusicLinkRow, } from "./chat-types/music-links-state";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";
import type { ChatState, } from "./types";

const log = rootLog.child({ module: "chat-music-links", },);

export const chatMusicLinks: Partial<ChatState & ChatMusicLinksState> & ThisType<ChatState & ChatMusicLinksState> = {
  _musicLinks: [] as MusicLinkRow[],
  _musicLinksLoading: false,
  _musicLinksConfirmDelete: null as string | null,
  _musicLinkUrl: "",
  _musicLinkError: "",
  _musicLinkSaving: false,

  /**
   * @returns {void}
   */
  toggleMusicLinksPanel() {
    const store = (window as { Alpine?: { store: (n: string,) => Record<string, unknown> } }).Alpine?.store("ui",) as
      | Record<string, boolean>
      | undefined;

    if (store && "showMusicLinksPanel" in store) {
      store.showMusicLinksPanel = !store.showMusicLinksPanel;
    }

    this._musicLinks = [];
    this._musicLinksConfirmDelete = null;
    this._musicLinkUrl = "";
    this._musicLinkError = "";
    if (store?.showMusicLinksPanel && this.activeChat) {
      void this.loadMusicLinks();
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async loadMusicLinks() {
    const chatId = this.activeChat;
    if (!chatId) { return; }
    this._musicLinksLoading = true;
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/music-links`,);
      if (res.ok) {
        const body = await safeResponseJson(res,) as any;
        if (body === null) { throw new Error("Malformed JSON response",); }
        // Stale-response guard: the user switched chats while this fetch was in flight.
        if (this.activeChat !== chatId) { return; }
        this._musicLinks = (body.data as MusicLinkRow[]) ?? [];
      }
    } catch (error) {
      if (this.activeChat !== chatId) { return; }
      log.warn("loadMusicLinks failed", { error: String(error,), },);
    }

    if (this.activeChat === chatId) { this._musicLinksLoading = false; }
  },

  /**
   * @returns {Promise<void>}
   */
  async addMusicLink() {
    const chatId = this.activeChat;
    if (!chatId || !this._musicLinkUrl) { return; }
    const url = this._musicLinkUrl.trim();
    this._musicLinkError = "";
    this._musicLinkSaving = true;
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/music-links`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ url, },),
      },);

      if (this.activeChat !== chatId) { return; }

      if (res.ok) {
        this._musicLinkUrl = "";
        await this.loadMusicLinks();
      } else {
        const err = ((await safeResponseJson(res,)) ?? ({
          error: t("toasts.failedAddMusicLink",),
        })) as { error?: string };

        if (this.activeChat !== chatId) { return; }
        this._musicLinkError = err.error ?? t("toasts.failedAddMusicLink",);
      }
    } catch (error) {
      if (this.activeChat !== chatId) { return; }
      log.warn("addMusicLink failed", { error: String(error,), },);
      this._musicLinkError = t("toasts.networkError",);
    } finally {
      if (this.activeChat === chatId) { this._musicLinkSaving = false; }
    }
  },

  /**
   * @param {string} id
   * @returns {void}
   */
  confirmDeleteMusicLink(id: string,) {
    this._musicLinksConfirmDelete = id;
  },

  /**
   * @param {string} id
   * @returns {Promise<void>}
   */
  async deleteMusicLink(id: string,) {
    const chatId = this.activeChat;
    if (!chatId) { return; }
    try {
      const res = await apiFetch(`/api/v1/music-links/${id}`, {
        method: "DELETE",
      },);

      if (this.activeChat !== chatId) { return; }

      if (res.ok) {
        this._musicLinksConfirmDelete = null;
        await this.loadMusicLinks();
      } else {
        this._musicLinkError = t("toasts.failedDeleteMusicLink",);
      }
    } catch (error) {
      if (this.activeChat !== chatId) { return; }
      log.warn("deleteMusicLink failed", { error: String(error,), },);
    }
  },
};

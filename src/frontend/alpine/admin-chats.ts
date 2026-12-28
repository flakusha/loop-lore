// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { AdminChatRow, AdminPaginatedEnvelope, } from "../../validation/schemas/responses";
import { t, } from "./i18n";
import { log as rootLog, } from "./logger";
import { parseOr, } from "./validation";

const log = rootLog.child({ module: "admin-chats", },);

type ChatRow = AdminChatRow;

let chatsSeq = 0;

const EMPTY_ADMIN_CHATS = { data: [], total: 0, page: 1, pageSize: 50, };

export const adminChats = {
  adminChats: [] as ChatRow[],
  chatPage: 1,
  chatTotal: 0,
  loadingChats: false,
  chatsError: "",
  confirmDeleteChat: "",
  chatSearch: "",
  chatTypeFilter: "",

  /**
   * @returns {Promise<void>}
   */
  async loadChats() {
    const seq = ++chatsSeq;
    this.loadingChats = true;
    this.chatsError = "";
    try {
      let url = `/api/v1/admin/chats?page=${this.chatPage}&pageSize=${(this as any).pageSize}`;
      if (this.chatSearch) { url += `&q=${encodeURIComponent(this.chatSearch,)}`; }
      if (this.chatTypeFilter) { url += `&type=${this.chatTypeFilter}`; }
      const res = await apiFetch(url, { headers: { Accept: "application/json", }, },);
      if (seq !== chatsSeq) { return; }
      if (!res.ok) {
        this.chatsError = t("errors.loadFailed",);
        return;
      }

      const data = parseOr(
        AdminPaginatedEnvelope(AdminChatRow,),
        await safeResponseJson(res,),
        EMPTY_ADMIN_CHATS,
      );

      if (seq !== chatsSeq) { return; }

      this.adminChats = data.data;
      this.chatTotal = data.total;
    } catch (error) {
      if (seq !== chatsSeq) { return; }
      const status = (error as { status?: number }).status;
      log.warn("Network error loading chats",);
      this.chatsError = typeof status === "number" && error instanceof Error && error.message
        ? error.message
        : t("errors.loadFailed",);
    } finally {
      if (seq === chatsSeq) { this.loadingChats = false; }
    }
  },
  get chatPages(): number {
    return Math.max(1, Math.ceil(this.chatTotal / (this as any).pageSize,),);
  },
  /**
   * @param {number} p
   * @returns {Promise<void>}
   */
  async goChatsPage(p: number,) {
    this.chatPage = p;
    await this.loadChats();
  },
  /**
   * @param {string} chatId
   * @returns {Promise<void>}
   */
  async deleteChat(chatId: string,) {
    if (this.confirmDeleteChat !== chatId) { return; }
    try {
      const res = await apiFetch(`/api/v1/admin/chats/${chatId}`, { method: "DELETE", },);
      if (res.ok) {
        showToast("success", t("toasts.chatDeleted",),);
        this.confirmDeleteChat = "";
        await this.loadChats();
        await (this as any).loadOverview();
      } else {
        const err = await safeResponseJson(res,) as Record<string, any>;
        if (err === null) {
          throw new Error("Malformed JSON response",);
        }

        showToast("error", err.error || t("toasts.failed",),);
      }
    } catch (error) {
      const status = (error as { status?: number }).status;
      showToast(
        "error",
        typeof status === "number" && error instanceof Error && error.message
          ? error.message
          : t("toasts.networkError",),
      );
    }
  },
  /**
   * @returns {void}
   */
  searchChats() {
    this.chatPage = 1;
    this.loadChats();
  },
  /**
   * @returns {void}
   */
  clearChatFilters() {
    this.chatSearch = "";
    this.chatTypeFilter = "";
    this.chatPage = 1;
    this.loadChats();
  },
};

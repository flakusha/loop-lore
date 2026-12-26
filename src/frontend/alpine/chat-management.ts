// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 260
import { safeResponseJson, } from "../../utils";
import { reduceSelection, } from "./chat-utils/selection";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";
import type { ChatState, } from "./types";

const log = rootLog.child({ module: "chat", },);

export const chatManagement: Partial<ChatState> & ThisType<ChatState> = {
  _renameChatId: "",
  _renameChatName: "",
  selectedChats: [] as string[],
  _chatSelectionAnchorId: null as string | null,
  _chatBulkBusy: false,

  async deleteChat(chatId: string, event: Event,) {
    log.info("deleteChat", { chatId, },);
    if (!confirm("Delete this chat and all its messages?",)) { return; }
    event.stopImmediatePropagation();
    const button = event.currentTarget as HTMLElement | null;
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}`, { method: "DELETE", },);
      if (res.ok) {
        const filtered: typeof this.chats = [];
        for (const c of this.chats) { if (c.id !== chatId) { filtered.push(c,); } }
        this.chats = filtered;
        if (this.activeChat === chatId) {
          this.activeChat = null;
          this.activeChatName = t("chats.welcomeTitle",);
          this.messages = [];
          Alpine.store("ui",).hasActiveChat = false;
          const titleEl = document.querySelector("#page-title",);
          if (titleEl) { titleEl.textContent = this.activeChatName; }
        }

        this.$dispatch?.("show-toast", { type: "success", message: t("toasts.chatDeleted",), },);
      } else {
        const err = await safeResponseJson(res,) as Record<string, any>;
        if (err === null) {
          throw new Error("Malformed JSON response",);
        }

        this.$dispatch?.("show-toast", { type: "error", message: err.error || t("toasts.failedDeleteChat",), },);
      }
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkErrorDeletingChat",), },);
    }

    button?.blur();
  },

  openRenameModal(chatId: string,) {
    log.info("openRenameModal", { chatId, },);
    const chat = this.chats.find((c,) => c.id === chatId);
    this._renameChatId = chatId;
    this._renameChatName = chat?.name ?? t("chats.untitledChat",);
    Alpine.store("ui",).showRenameModal = true;
  },

  async confirmRenameChat() {
    log.info("confirmRenameChat", { chatId: this._renameChatId, },);
    const name = this._renameChatName.trim();
    if (!name || name === this.chats.find((c,) => c.id === this._renameChatId)?.name) {
      Alpine.store("ui",).showRenameModal = false;
      return;
    }

    try {
      const res = await apiFetch(`/api/v1/chats/${this._renameChatId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ name, },),
      },);

      if (res.ok) {
        const chat = this.chats.find((c,) => c.id === this._renameChatId);
        if (chat) { chat.name = name; }
        if (this.activeChat === this._renameChatId) {
          this.activeChatName = name;
          const titleEl = document.querySelector("#page-title",);
          if (titleEl) { titleEl.textContent = name; }
        }

        Alpine.store("ui",).showRenameModal = false;
        this.$dispatch?.("show-toast", { type: "success", message: t("toasts.chatRenamed",), },);
      } else {
        const err = await safeResponseJson(res,) as Record<string, any>;
        if (err === null) {
          throw new Error("Malformed JSON response",);
        }

        this.$dispatch?.("show-toast", { type: "error", message: err.error || t("toasts.failedRenameChat",), },);
      }
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkErrorRenamingChat",), },);
    }
  },

  async renameChat(chatId: string,) {
    this.openRenameModal(chatId,);
  },

  async toggleChatPin(chatId: string,) {
    const chat = this.chats.find((c,) => c.id === chatId);
    if (!chat) { return; }
    const pinned = !chat.isPinned;
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ isPinned: pinned, },),
      },);

      if (res.ok) {
        chat.isPinned = pinned ? 1 : 0;
        this.chats = [...this.chats,];
      } else {
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedUpdatePinState",), },);
      }
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkErrorUpdatingPinState",), },);
    }
  },

  toggleChatSelection(chatId: string, shiftKey = false,) {
    const visibleIds = this.chats.map((c,) => c.id);
    const next = reduceSelection(this.selectedChats, this._chatSelectionAnchorId, visibleIds, shiftKey, chatId,);
    this.selectedChats = next.ids;
    this._chatSelectionAnchorId = next.anchor;
  },

  async batchArchive() {
    const ids = this.selectedChats;
    if (ids.length === 0) { return; }
    try {
      const res = await apiFetch("/api/v1/chats/batch/archive", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ ids, },),
      },);

      if (res.ok) {
        const filtered: typeof this.chats = [];
        for (const c of this.chats) { if (!ids.includes(c.id,)) { filtered.push(c,); } }
        this.chats = filtered;
        this.selectedChats = [];
        this.$dispatch?.("show-toast", {
          type: "success",
          message: t("toasts.archivedCount", { count: String(ids.length,), },),
        },);
      } else {
        const err = await safeResponseJson(res,) as Record<string, any>;
        if (err === null) {
          throw new Error("Malformed JSON response",);
        }

        this.$dispatch?.("show-toast", { type: "error", message: err.error || t("toasts.failedArchive",), },);
      }
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkErrorArchivingChats",), },);
    }
  },

  async batchDelete() {
    if (this._chatBulkBusy) { return; }
    const ids = [...this.selectedChats,];
    if (ids.length === 0) { return; }
    if (!confirm(t("modals.deleteChatsCount", { count: String(ids.length,), },),)) { return; }
    this._chatBulkBusy = true;
    try {
      const res = await apiFetch("/api/v1/chats/batch/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ ids, },),
      },);

      if (res.ok) {
        const data = await safeResponseJson(res,) as { succeeded?: string[] } | null;
        const succeeded = data?.succeeded ?? ids;
        const succeededSet = new Set(succeeded,);
        const filtered: typeof this.chats = [];
        for (const c of this.chats) { if (!succeededSet.has(c.id,)) { filtered.push(c,); } }
        this.chats = filtered;
        this.selectedChats = this.selectedChats.filter((id,) => !succeededSet.has(id,));
        if (this.activeChat && succeededSet.has(this.activeChat,)) {
          this.activeChat = null;
          this.activeChatName = t("chats.welcomeTitle",);
          this.messages = [];
          Alpine.store("ui",).hasActiveChat = false;
        }

        this.$dispatch?.("show-toast", {
          type: "success",
          message: t("toasts.deletedCount", { count: String(succeeded.length,), },),
        },);
      } else {
        const err = await safeResponseJson(res,) as Record<string, any>;
        if (err === null) {
          throw new Error("Malformed JSON response",);
        }

        this.$dispatch?.("show-toast", { type: "error", message: err.error || t("toasts.failedDelete",), },);
      }
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkErrorDeletingChats",), },);
    } finally {
      this._chatBulkBusy = false;
    }
  },

  async batchExport() {
    const ids = this.selectedChats;
    if (ids.length === 0) { return; }
    try {
      const res = await apiFetch("/api/v1/chats/batch/export", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ ids, },),
      },);

      if (res.ok) {
        const blob = await res.blob();
        const url = URL.createObjectURL(blob,);
        const a = document.createElement("a",);
        a.href = url;
        a.download = "chats-export.json";
        a.click();
        URL.revokeObjectURL(url,);
        this.$dispatch?.("show-toast", {
          type: "success",
          message: t("toasts.exportedCount", { count: String(ids.length,), },),
        },);
      } else {
        const err = await safeResponseJson(res,) as Record<string, any>;
        if (err === null) {
          throw new Error("Malformed JSON response",);
        }

        this.$dispatch?.("show-toast", { type: "error", message: err.error || t("toasts.failedExport",), },);
      }
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkErrorExportingChats",), },);
    }
  },

  async batchExportRenpy() {
    const ids = this.selectedChats;
    if (ids.length === 0) { return; }
    try {
      const res = await apiFetch("/api/renpy/export@v1", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ chatIds: ids, },),
      },);

      if (res.ok) {
        const blob = await res.blob();
        const url = URL.createObjectURL(blob,);
        const a = document.createElement("a",);
        a.href = url;
        a.download = "renpy-export.zip";
        a.click();
        URL.revokeObjectURL(url,);
        this.$dispatch?.("show-toast", {
          type: "success",
          message: t("toasts.exportedCount", { count: String(ids.length,), },),
        },);
      } else {
        const err = await safeResponseJson(res,) as Record<string, any>;
        if (err === null) {
          throw new Error("Malformed JSON response",);
        }

        this.$dispatch?.("show-toast", { type: "error", message: err.error || t("toasts.failedExport",), },);
      }
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkErrorExportingChats",), },);
    }
  },

  async unarchiveChat(chatId: string,) {
    log.info("unarchiveChat", { chatId, },);
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/unarchive`, { method: "POST", },);
      if (res.ok) {
        await this.loadChats();
        this.$dispatch?.("show-toast", { type: "success", message: t("toasts.chatUnarchived",), },);
      } else {
        const err = (await safeResponseJson(res,) ?? ({} as { error?: string })) as { error?: string };
        this.$dispatch?.("show-toast", { type: "error", message: err.error || t("toasts.failedUnarchiveChat",), },);
      }
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkErrorUnarchivingChat",), },);
    }
  },
};

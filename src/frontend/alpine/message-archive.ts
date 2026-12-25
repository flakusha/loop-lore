// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Message archive / restore ─
import { safeResponseJson, } from "../../utils";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { log as rootLog, } from "./logger";
import type { ChatState, } from "./types";

const log = rootLog.child({ module: "message-archive", },);

export const messageArchive: Partial<ChatState> & ThisType<ChatState> = {
  _archiveConfirmOpen: false,
  _archiveConfirmId: null,

  /**
   * @param {string} messageId
   * @returns {Promise<void>}
   */
  async archiveMessage(messageId: string,) {
    if (!this.activeChat) { return; }
    try {
      const res = await apiFetch(`/api/v1/messages/${messageId}/archive`, {
        method: "POST",
      },);

      if (res.ok) {
        const filtered = [];
        for (const m of this.messages) {
          if (m.id !== messageId) { filtered.push(m,); }
        }

        this.messages = filtered;
        this.$dispatch?.("show-toast", { type: "success", message: t("toasts.messageArchived",), },);
      } else {
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedArchiveMessage",), },);
      }
    } catch (error) {
      log.warn("archiveMessage failed", { error: String(error,), },);
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedArchiveMessage",), },);
    }

    this._archiveConfirmOpen = false;
    this._archiveConfirmId = null;
  },

  /**
   * @param {string} messageId
   * @returns {Promise<void>}
   */
  async restoreMessage(messageId: string,) {
    if (!this.activeChat) { return; }
    try {
      const res = await apiFetch(`/api/v1/messages/${messageId}/restore`, {
        method: "POST",
      },);

      if (res.ok) {
        this.$dispatch?.("show-toast", { type: "success", message: t("toasts.messageRestored",), },);
      } else {
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedRestoreMessage",), },);
      }
    } catch (error) {
      log.warn("restoreMessage failed", { error: String(error,), },);
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedRestoreMessage",), },);
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async purgeArchivedMessages() {
    if (!this.activeChat) { return; }
    if (!confirm("Permanently delete archived messages older than the retention window?",)) { return; }
    try {
      const res = await apiFetch(`/api/v1/chats/${this.activeChat}/messages/purge`, { method: "POST", },);
      if (res.ok) {
        const body = (await safeResponseJson(res,)) as ({ purged?: number }) | null;
        if (body === null) { throw new Error("Malformed JSON response",); }
        this.$dispatch?.(
          "show-toast",
          { type: "success", message: t("toasts.purgedArchivedCount", { count: body.purged ?? 0, },), },
        );
      } else {
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedPurgeArchived",), },);
      }
    } catch (error) {
      log.warn("purgeArchivedMessages failed", { error: String(error,), },);
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedPurgeArchived",), },);
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async confirmArchive() {
    if (this._archiveConfirmId) {
      await this.archiveMessage(this._archiveConfirmId,);
    }
  },

  /**
   * @returns {void}
   */
  cancelArchive() {
    this._archiveConfirmOpen = false;
    this._archiveConfirmId = null;
  },
};

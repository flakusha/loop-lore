// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/frontend/alpine/notification-center.ts
//
// Notification center: full-page list of the user's notifications (read and
// unread) with an All/Unread list toggle, mark-read-on-open, a "mark all read"
// action, and per-type mute filters that persist against the user's
// notification preferences. The header bell dropdown (user-notifications.ts)
// stays the lightweight chat-header surface; this component backs the
// standalone `/views/notifications` page.

import { toDate, } from "../../utils/date";
import { formatDisplayDate, } from "./chat-utils/time";
import { t, } from "./i18n";
import { jsonBody, jsonParseOr, } from "./json";
import { NOTIFICATION_TYPE_ICONS, notificationTypeList, } from "./notification-types";
import type { NotificationCenterItem, NotificationCenterState, } from "./types";

/**
 * PATCH one notification (or read-all) and report whether the server accepted
 * it. Returns false on any non-2xx response or network failure so callers only
 * mutate local state after the request actually succeeded.
 * @param path API path relative to the notifications root
 * @param body optional JSON body; omitted for the read-all endpoint
 * @returns {Promise<boolean>} true when the PATCH returned a 2xx status
 */
async function patchNotifications(path: string, body?: string,): Promise<boolean> {
  try {
    const res = await apiFetch(
      `/api/v1/notifications/${path}`,
      body === undefined
        ? { method: "PATCH", }
        : {
          method: "PATCH",
          headers: { "Content-Type": "application/json", },
          body,
        },
    );

    return res.ok;
  } catch {
    return false;
  }
}

globalThis.notificationCenter = function(): NotificationCenterState {
  return {
    loaded: false,
    saving: false,
    items: [] as NotificationCenterItem[],
    filter: "all",
    showFilters: false,
    prefs: {} as Record<string, boolean>,
    types: notificationTypeList(),

    /**
     * @returns {void}
     */
    init() {
      void this.refresh();
      void this.loadPrefs();
    },

    /**
     * @returns {Promise<void>}
     */
    async refresh() {
      try {
        const res = await apiFetch("/api/v1/notifications",);
        if (!res.ok) { return; }
        const data = jsonParseOr<{ items: NotificationCenterItem[] }>(await res.text(), { items: [], },);
        this.items = data.items ?? [];
        this.loaded = true;
      } catch {
        /* ignore */
      }
    },

    /** Notifications visible under the active filter. */
    /**
     * @returns {NotificationCenterItem[]}
     */
    visible() {
      if (this.filter === "all") { return this.items; }
      const out: NotificationCenterItem[] = [];
      for (const n of this.items) { if (!n.read) { out.push(n,); } }
      return out;
    },

    /** Number of unread notifications across the whole list. */
    /**
     * @returns {number}
     */
    unreadCount() {
      let count = 0;
      for (const n of this.items) { if (!n.read) { count += 1; } }
      return count;
    },

    /**
     * Mark-read on open, then follow the notification link when present.
     * @param item
     */
    async onOpen(item: NotificationCenterItem,) {
      if (!item.read && !(await patchNotifications(item.id, jsonBody({ read: true, },),))) {
        globalThis.showToast("error", t("toasts.failed",),);
      } else if (!item.read) {
        item.read = 1;
      }

      if (item.link) { globalThis.location.assign(item.link,); }
    },

    /**
     * Mark a single notification read without navigating.
     * @param id
     */
    async markRead(id: string,) {
      if (!(await patchNotifications(id,))) {
        globalThis.showToast("error", t("toasts.failed",),);
        return;
      }

      const item = this.items.find((n,) => n.id === id);
      if (item) { item.read = 1; }
    },

    /**
     * @returns {Promise<void>}
     */
    async markAllRead() {
      if (!(await patchNotifications("read-all",))) {
        globalThis.showToast("error", t("toasts.failed",),);
        return;
      }

      this.items = Array.from(this.items, (n,) => ({ ...n, read: 1, }),);
    },

    /**
     * @returns {Promise<void>}
     */
    async loadPrefs() {
      try {
        const res = await apiFetch("/api/v1/notifications/preferences",);
        if (!res.ok) { return; }
        const data = jsonParseOr<{ enabled: Record<string, boolean> }>(await res.text(), { enabled: {}, },);
        this.prefs = data.enabled ?? {};
      } catch {
        /* ignore */
      }
    },

    /**
     * Flip the mute setting for one notification type.
     * @param key
     */
    async toggleType(key: string,) {
      this.prefs = { ...this.prefs, [key]: !this.prefs[key], };
      await this.savePrefs();
    },

    /**
     * @returns {Promise<void>}
     */
    async savePrefs() {
      this.saving = true;
      try {
        await apiFetch("/api/v1/notifications/preferences", {
          method: "PATCH",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ enabled: this.prefs, },),
        },);
      } catch {
        /* ignore */
      } finally {
        this.saving = false;
      }
    },

    /**
     * @param {string} type
     * @returns {string}
     */
    iconFor(type: string,): string {
      return NOTIFICATION_TYPE_ICONS[type] ?? "i";
    },

    /**
     * @param {string | undefined} iso
     * @returns {string}
     */
    timeAgo(iso: string | undefined,): string {
      if (!iso) { return ""; }
      const then = toDate(iso,).getTime();
      if (Number.isNaN(then,)) { return ""; }
      return formatDisplayDate(iso, "datetime",);
    },
  };
};

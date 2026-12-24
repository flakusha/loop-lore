// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/frontend/alpine/user-notifications.ts
//
// Notification bell + preferences Alpine components.
//  - notificationsBell(): header bell, dropdown list, SSE-driven updates, toasts
//  - notificationPrefs(): Settings → Notifications panel (per-type toggles + mutes)
//
// Reuses the existing global `showToast` (declared on Window) for push toasts.

import { safeResponseJson, } from "../../utils";
import { NotificationsEvent, NotificationsRefresh, } from "../../validation/schemas/responses";
import { t, } from "./i18n";
import { jsonBody, jsonParseOr, } from "./json";
import { NOTIFICATION_TYPE_ICONS, notificationTypeList, } from "./notification-types";
import type { NotificationBellState, NotificationPrefsState, } from "./types";
import { parseOr, } from "./validation";

let bellStream: EventSource | null = null;

/**
 * Mirror the bell's unread count into the installed-app Badging API.
 * Progressive enhancement only: unsupported browsers and rejected badge calls
 * are ignored so the in-app bell stays authoritative.
 * @param unreadCount
 * @returns {void}
 */
export function syncAppBadge(unreadCount: number,): void {
  if (typeof navigator === "undefined") { return; }
  try {
    if (unreadCount > 0) {
      if (typeof navigator.setAppBadge !== "function") { return; }
      void navigator.setAppBadge(unreadCount,).catch(() => undefined);
      return;
    }

    if (typeof navigator.clearAppBadge !== "function") { return; }
    void navigator.clearAppBadge().catch(() => undefined);
  } catch {
    /* Badging API unavailable or threw synchronously; keep the bell working. */
  }
}

globalThis.notificationsBell = function(): NotificationBellState {
  return {
    open: false,
    unreadCount: 0,
    items: [],

    /**
     * @returns {void}
     */
    init() {
      void this.refresh();
      this.connect();
    },

    /**
     * @returns {Promise<void>}
     */
    async refresh() {
      try {
        const res = await apiFetch("/api/v1/notifications?unread=true",);
        if (!res.ok) { return; }
        const data = parseOr(NotificationsRefresh, await safeResponseJson(res,), { items: [], },);
        this.items = data.items;
        let unread = 0;
        for (const i of this.items) { if (!i.read) { unread += 1; } }
        this.unreadCount = unread;
        syncAppBadge(unread,);
      } catch {
        /* ignore */
      }
    },

    /**
     * @returns {void}
     */
    connect() {
      // One EventSource per page (an SSE connection is per-tab, not per
      // component instance), but every instance binds its own listener so a
      // late-mounted bell still receives events instead of silently never
      // connecting.
      if (!bellStream) {
        bellStream = new EventSource("/api/v1/notifications/stream",);
      }

      bellStream.addEventListener("notifications", (ev: MessageEvent,) => {
        let valid = true;
        const data = parseOr(
          NotificationsEvent,
          jsonParseOr(ev.data, null,),
          {
            unreadCount: 0,
            items: [],
          },
          () => {
            valid = false;
          },
        );

        if (!valid) { return; }

        const known = new Set(Array.from(this.items, (i,) => i.id,),);
        for (const n of data.items) {
          if (!known.has(n.id,)) { globalThis.showToast("info", n.title,); }
        }

        this.items = data.items;
        let unread = 0;
        if (data.unreadCount == null) {
          for (const i of data.items) { if (!i.read) { unread += 1; } }
        } else {
          unread = data.unreadCount;
        }

        this.unreadCount = unread;
        syncAppBadge(unread,);
      },);
    },

    /**
     * @returns {void}
     */
    toggle() {
      this.open = !this.open;
      if (this.open) { void this.refresh(); }
    },

    /**
     * @param {string} type
     * @returns {string}
     */
    iconFor(type: string,): string {
      return NOTIFICATION_TYPE_ICONS[type] ?? "i";
    },

    /**
     * @param {string} id
     * @returns {Promise<void>}
     */
    async markRead(id: string,) {
      try {
        const res = await apiFetch(`/api/v1/notifications/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ read: true, },),
        },);

        if (!res.ok) {
          globalThis.showToast("error", t("toasts.failed",),);
          return;
        }
      } catch {
        globalThis.showToast("error", t("toasts.networkError",),);
        return;
      }

      this.items = Array.from(this.items, (i,) => (i.id === id ? { ...i, read: 1, } : i),);
      let unread = 0;
      for (const i of this.items) { if (!i.read) { unread += 1; } }
      this.unreadCount = unread;
      syncAppBadge(unread,);
    },

    /**
     * @returns {Promise<void>}
     */
    async markAllRead() {
      try {
        const res = await apiFetch("/api/v1/notifications/read-all", { method: "PATCH", },);
        if (!res.ok) {
          globalThis.showToast("error", t("toasts.failed",),);
          return;
        }
      } catch {
        globalThis.showToast("error", t("toasts.networkError",),);
        return;
      }

      this.items = Array.from(this.items, (i,) => ({ ...i, read: 1, }),);
      this.unreadCount = 0;
      syncAppBadge(0,);
    },

    /**
     * @param {string} id
     * @returns {Promise<void>}
     */
    async dismiss(id: string,) {
      try {
        const res = await apiFetch(`/api/v1/notifications/${id}`, { method: "DELETE", },);
        if (!res.ok) {
          globalThis.showToast("error", t("toasts.failed",),);
          return;
        }
      } catch {
        globalThis.showToast("error", t("toasts.networkError",),);
        return;
      }

      const filteredItems: typeof this.items = [];
      for (const i of this.items) { if (i.id !== id) { filteredItems.push(i,); } }
      this.items = filteredItems;
      let unread = 0;
      for (const i of this.items) { if (!i.read) { unread += 1; } }
      this.unreadCount = unread;
      syncAppBadge(unread,);
    },

    /**
     * @param {string | null} link
     * @returns {void}
     */
    goTo(link: string | null,) {
      if (link) { globalThis.location.assign(link,); }
      this.open = false;
    },
  };
};

globalThis.notificationPrefs = function(): NotificationPrefsState {
  return {
    loaded: false,
    saving: false,
    enabled: {},
    mutedWorlds: [] as string[],
    types: notificationTypeList(),

    /**
     * @returns {void}
     */
    init() {
      void this.refresh();
    },

    /**
     * @returns {Promise<void>}
     */
    async refresh() {
      try {
        const res = await apiFetch("/api/v1/notifications/preferences",);
        if (!res.ok) { return; }
        const data = (await safeResponseJson(res,)) as {
          enabled: Record<string, boolean>;
          mutedWorlds: string[];
        };

        if (data === null) {
          throw new Error("Malformed JSON response",);
        }

        this.enabled = data.enabled ?? {};
        this.mutedWorlds = data.mutedWorlds ?? [];
        this.loaded = true;
      } catch {
        /* ignore */
      }
    },

    /**
     * @param {string} key
     * @returns {Promise<void>}
     */
    async toggleType(key: string,) {
      this.enabled = { ...this.enabled, [key]: !this.enabled[key], };
      await this.save();
    },

    /**
     * @param {string} worldId
     * @returns {Promise<void>}
     */
    async toggleMuteWorld(worldId: string,) {
      const has = this.mutedWorlds.includes(worldId,);
      if (has) {
        const filtered: string[] = [];
        for (const w of this.mutedWorlds) { if (w !== worldId) { filtered.push(w,); } }
        this.mutedWorlds = filtered;
      } else {
        this.mutedWorlds = [...this.mutedWorlds, worldId,];
      }

      await this.save();
    },

    /**
     * @returns {Promise<void>}
     */
    async save() {
      this.saving = true;
      try {
        await apiFetch("/api/v1/notifications/preferences", {
          method: "PATCH",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ enabled: this.enabled, mutedWorlds: this.mutedWorlds, },),
        },);
      } catch {
        /* ignore */
      } finally {
        this.saving = false;
      }
    },
  };
};

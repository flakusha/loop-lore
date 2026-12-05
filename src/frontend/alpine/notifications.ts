// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/frontend/alpine/notifications.ts
//
// In-app chat notifications. A single NotificationsManager opens an SSE
// stream (`/api/v1/activity/stream`) AND polls `/api/v1/chats/activity`. Both
// read the same server source, so they revalidate each other: a dropped
// SSE connection is repaired by the next poll, a missed poll is covered
// by the next SSE event. Unseen counts drive sidebar/chat-list badges
// and a toast when a message lands in a chat the user isn't viewing.
import { safeResponseJson, } from "../../utils";
import { ActivitySnapshot, } from "../../validation/schemas/responses";
import { t, } from "./i18n";
import { jsonParseOr, } from "./json";
import { log as rootLog, } from "./logger";
import { parseOr, } from "./validation";

const log = rootLog.child({ module: "notifications", },);

interface ActivityEntry {
  unseenCount: number;
  lastMessageCreatedAt: string | null;
  chatName: string;
}

interface ManagerState {
  unseen: Record<string, number>;
  activeChatId: string | null;
}

const POLL_INTERVAL_MS = 15_000;

/**
 * Coordinates SSE + polling and reflects unseen counts into the DOM.
 */
export class NotificationsManager {
  private state: ManagerState = { unseen: {}, activeChatId: null, };
  private es: EventSource | null = null;
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private started = false;
  private syncHandler: (() => void) | null = null;
  private beforeUnloadHandler: (() => void) | null = null;

  /** */
  /**
   * @returns {void}
   */
  start(): void {
    if (this.started) { return; }
    this.started = true;

    this.openStream();
    this.poll();
    this.pollTimer = setInterval(() => this.poll(), POLL_INTERVAL_MS,);

    this.syncHandler = () => this.syncFromDom();
    this.beforeUnloadHandler = () => this.stop();
    document.addEventListener("htmx:after:swap", this.syncHandler,);
    window.addEventListener("beforeunload", this.beforeUnloadHandler,);
  }

  /** */
  /**
   * @returns {void}
   */
  stop(): void {
    this.es?.close();
    this.es = null;
    if (this.pollTimer) { clearInterval(this.pollTimer,); }
    this.pollTimer = undefined;
    if (this.syncHandler) {
      document.removeEventListener("htmx:after:swap", this.syncHandler,);
      this.syncHandler = null;
    }

    if (this.beforeUnloadHandler) {
      window.removeEventListener("beforeunload", this.beforeUnloadHandler,);
      this.beforeUnloadHandler = null;
    }

    this.started = false;
  }

  /**
   * Mark a chat read (POST) and clear its local unseen state.
   * @param chatId
   */
  async markRead(chatId: string,): Promise<void> {
    try {
      await apiFetch(`/api/v1/chats/${chatId}/mark-read`, { method: "PUT", },);
    } catch {
      // network error — local state still updated below
    }

    this.state.unseen[chatId] = 0;
    this.renderBadge(chatId,);
  }

  /**
   * @param chatId
   */
  setActiveChat(chatId: string | null,): void {
    this.state.activeChatId = chatId;
  }

  /**
   * Read unseen count for a specific chat.
   * @param chatId
   * @returns the number of unseen messages in the chat.
   */
  getUnseenCount(chatId: string,): number {
    return this.state.unseen[chatId] ?? 0;
  }

  /** Read all unseen counts (for components that need the full map). */
  /**
   * @returns {Record<string, number>}
   */
  getAllUnseen(): Record<string, number> {
    return { ...this.state.unseen, };
  }

  /**
   * Clear unseen count for a chat locally (without POST).
   * @param chatId
   */
  clearUnseen(chatId: string,): void {
    this.state.unseen[chatId] = 0;
    this.renderBadge(chatId,);
  }

  /** */
  /**
   * @returns {void}
   */
  private openStream(): void {
    if (typeof EventSource === "undefined") { return; }
    try {
      this.es = new EventSource("/api/v1/activity/stream",);
      this.es.addEventListener("activity", (ev,) => {
        const data = parseOr(ActivitySnapshot, jsonParseOr(ev.data, null,), { chats: {}, },);
        this.applySnapshot(data.chats,);
      },);

      this.es.addEventListener("error", () => {
        // Browser auto-reconnects; polling covers the gap.
      },);
    } catch (error) {
      log.warn("SSE unavailable — polling only", { error: String(error,), },);
    }
  }

  /** */
  /**
   * @returns {Promise<void>}
   */
  private async poll(): Promise<void> {
    try {
      const res = await apiFetch("/api/v1/chats/activity",);
      if (!res.ok) { return; }
      const data = parseOr(ActivitySnapshot, await safeResponseJson(res,), { chats: {}, },);
      this.applySnapshot(data.chats,);
    } catch (error) {
      log.warn("Activity poll failed", { error: String(error,), },);
    }
  }

  /**
   * Merge a server snapshot into local state and update UI.
   * @param chats
   */
  private applySnapshot(chats: Record<string, ActivityEntry>,): void {
    for (const [chatId, entry,] of Object.entries(chats,)) {
      const prev = this.state.unseen[chatId] ?? 0;
      const next = entry.unseenCount ?? 0;
      this.state.unseen[chatId] = next;
      this.renderBadge(chatId,);

      // Toast only on a genuine increase in a chat not currently open.
      if (next > prev && chatId !== this.state.activeChatId) {
        showToast("info", t("toasts.newMessage", { name: entry.chatName ?? t("chats.untitledChat",), },),);
      }
    }
  }

  /**
   * @param chatId
   */
  // ponytail: badge DOM reflects unseen counts; no Alpine store for per-chat unseen counts, kept.
  private renderBadge(chatId: string,): void {
    const host = document.querySelector<HTMLElement>(`[data-chat-id="${CSS.escape(chatId,)}"]`,);
    if (!host) { return; }

    const count = this.state.unseen[chatId] ?? 0;
    const existing = host.querySelector<HTMLElement>(".badge",);

    if (count > 0) {
      const badge = existing ?? document.createElement("span",);
      badge.className = "badge unread";
      badge.textContent = count > 99 ? "99+" : String(count,);
      if (!existing) { host.append(badge,); }
      host.classList.add("has-unread",);
      return;
    }

    existing?.remove();
    host.classList.remove("has-unread",);
  }

  /** Re-read the active chat from the DOM after an htmx swap. */
  /**
   * @returns {void}
   */
  private syncFromDom(): void {
    const open = document.querySelector<HTMLElement>("[data-chat-id].active, [data-active-chat]",);
    const id = open?.dataset.chatId ?? open?.dataset.activeChat ?? null;
    this.setActiveChat(id,);
    if (id) {
      void (async () => {
        try {
          await this.markRead(id,);
        } catch {
          /* non-critical */
        }
      })();
    }
  }
}

const manager = new NotificationsManager();
(globalThis as { notifications?: NotificationsManager }).notifications = manager;

document.addEventListener("alpine:init", () => {
  manager.start();
},);

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Full-screen notifications list (F10) over the REST notification routes.
 * `a` marks all read, `e` marks the selected row read, `D` (capital, explicit)
 * deletes the selected row, `r` refreshes, Esc/q closes via the shell chain.
 */
import { API_BASE, fetchJson, } from "./chat/api";
import { renderFramed, } from "./frame";
import { escapeMarkup, } from "./markup";
import { type Component, type Focusable, matchesKey, } from "./pi";

// size-allow: 270

/** One notification row from GET /api/v1/notifications. */
export interface NotificationRow {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  read: 0 | 1;
  createdAt: string;
}

/** List notifications; `unreadOnly` adds `?unread=true`. */
export async function listNotifications(
  sessionToken: string | undefined,
  unreadOnly = true,
): Promise<{ ok: true; items: NotificationRow[] } | { ok: false; error: string }> {
  const suffix = unreadOnly ? "?unread=true" : "";
  const result = await request<{ items: NotificationRow[] }>(`/api/v1/notifications${suffix}`, sessionToken,);
  return result.ok ? { ok: true, items: result.data.items, } : result;
}

/** Read the unread counter. */
export async function getUnreadCount(
  sessionToken: string | undefined,
): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  const result = await request<{ count: number }>("/api/v1/notifications/unread-count", sessionToken,);
  return result.ok ? { ok: true, count: result.data.count, } : result;
}

/** Mark every notification read. */
export function readAllNotifications(
  sessionToken: string | undefined,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return request("/api/v1/notifications/read-all", sessionToken, { method: "PATCH", },);
}

/** Mark one notification read (the only supported read transition). */
export function markNotificationRead(
  id: string,
  sessionToken: string | undefined,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return request(
    `/api/v1/notifications/${encodeURIComponent(id,)}`,
    sessionToken,
    { method: "PATCH", body: { read: true, }, },
  );
}

/** Delete one notification. */
export function deleteNotification(
  id: string,
  sessionToken: string | undefined,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return request(`/api/v1/notifications/${encodeURIComponent(id,)}`, sessionToken, { method: "DELETE", },);
}

/** One bounded JSON request; returns an error string instead of throwing. */
async function request<T,>(
  path: string,
  sessionToken: string | undefined,
  init: { method?: string; body?: unknown } = {},
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const result = await fetchJson<T>(`${API_BASE}${path}`, {
    ...init,
    auth: sessionToken ? { sessionToken, } : undefined,
    handle401: false,
  },);

  if (!result.ok) {
    return { ok: false, error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message, };
  }

  return { ok: true, data: result.data, };
}

/** Construction options for {@link NotificationsOverlay}. */
export interface NotificationsOverlayOptions {
  sessionToken: string | undefined;
  onRequestRender?: () => void;
}

/** Full-screen notifications list; refreshes on every open. */
export class NotificationsOverlay implements Component, Focusable {
  focused = false;
  items: NotificationRow[] = [];
  unreadCount = 0;
  selected = 0;
  status = "";
  private visibleFlag = false;
  private sessionToken: string | undefined;
  private readonly requestRender: () => void;

  /** @param options - token and repaint hook */
  constructor(options: NotificationsOverlayOptions,) {
    this.sessionToken = options.sessionToken;
    this.requestRender = options.onRequestRender ?? ((): undefined => undefined);
  }

  /** Update the session token after sign-in / sign-out. */
  setSessionToken(token?: string,): void {
    this.sessionToken = token;
  }

  /** @returns whether the overlay is shown */
  isVisible(): boolean {
    return this.visibleFlag;
  }

  /** Open and refresh the list. */
  show(): void {
    this.visibleFlag = true;
    void this.refresh();
  }

  /** Close the overlay. */
  hide(): void {
    this.visibleFlag = false;
    this.requestRender();
  }

  /** @returns true when the overlay was open and is now closed */
  dismiss(): boolean {
    if (!this.visibleFlag) { return false; }
    this.hide();
    return true;
  }

  /** Reload notifications and the unread counter. */
  async refresh(): Promise<void> {
    const list = await listNotifications(this.sessionToken,);
    const count = await getUnreadCount(this.sessionToken,);

    if (!list.ok) {
      this.status = `Notifications failed: ${list.error}`;
      this.requestRender();
      return;
    }

    this.items = list.items;
    this.unreadCount = count.ok ? count.count : this.items.length;
    this.selected = Math.min(this.selected, Math.max(0, this.items.length - 1,),);
    this.status = `${this.items.length} unread · total unread ${this.unreadCount}`;
    this.requestRender();
  }

  /** Mark everything read, then refresh. */
  async readAll(): Promise<void> {
    const result = await readAllNotifications(this.sessionToken,);
    this.status = result.ok ? "All notifications marked read." : `Read-all failed: ${result.error}`;
    await this.refresh();
  }

  /** Mark the highlighted notification read. */
  async markSelected(): Promise<void> {
    const item = this.items[this.selected];
    if (!item) { return; }
    const result = await markNotificationRead(item.id, this.sessionToken,);
    this.status = result.ok ? "Marked read." : `Mark read failed: ${result.error}`;
    await this.refresh();
  }

  /** Delete the highlighted notification (explicit `D` key only). */
  async deleteSelected(): Promise<void> {
    const item = this.items[this.selected];
    if (!item) { return; }
    const result = await deleteNotification(item.id, this.sessionToken,);
    this.status = result.ok ? "Notification deleted." : `Delete failed: ${result.error}`;
    await this.refresh();
  }

  /** @param data - raw key data from pi-tui */
  handleInput(data: string,): void {
    if (!this.visibleFlag) { return; }

    if (matchesKey(data, "up",)) {
      this.selected = Math.max(0, this.selected - 1,);
      this.requestRender();
      return;
    }

    if (matchesKey(data, "down",)) {
      this.selected = Math.min(Math.max(0, this.items.length - 1,), this.selected + 1,);
      this.requestRender();
      return;
    }

    if (data === "a") {
      void this.readAll();
      return;
    }

    if (data === "e") {
      void this.markSelected();
      return;
    }

    if (data === "D") {
      void this.deleteSelected();
      return;
    }

    if (data === "r") { void this.refresh(); }
  }

  /** @param width - terminal columns */
  render(width: number,): readonly string[] {
    const rows: string[] = [
      ...this.items.slice(0, 40,).map((item, index,) => {
        const marker = index === this.selected ? ">" : " ";
        return `${marker}${index + 1}. [${item.type}] ${escapeMarkup(item.title,)} ${
          item.body ? `— ${escapeMarkup(item.body.slice(0, 100,),)}` : ""
        }`;
      },),
      ...(this.items.length === 0 ? ["(no unread notifications)",] : []),
      "",
      `{gray-fg}${
        escapeMarkup(this.status || "a: read all | e: mark read | D: delete | r: refresh | Esc: close",)
      }{/gray-fg}`,
    ];

    return renderFramed({
      title: `Notifications (${this.unreadCount} unread)`,
      rows,
      width: Math.max(24, width,),
      color: "yellow",
    },);
  }
}

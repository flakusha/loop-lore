// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Focused tests for the notifications overlay and its REST mutations. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import { setFetch, } from "./chat/api";
import {
  deleteNotification,
  getUnreadCount,
  listNotifications,
  markNotificationRead,
  NotificationsOverlay,
  readAllNotifications,
} from "./notifications-overlay";

/** Calls recorded by the injected client. */
const calls: Array<{ url: string; options: SafeFetchOptions }> = [];

/** One sample notification row. */
const ROW = {
  id: "n-1",
  type: "quest",
  title: "Quest updated",
  body: "New objective",
  link: null,
  read: 0 as const,
  createdAt: "2026-12-29T00:00:00Z",
};

afterEach(() => {
  calls.length = 0;
  setFetch(safeFetch,);
},);

describe("notification API wrappers", () => {
  it("pins URLs, methods and bodies of all five routes", async () => {
    const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      const payload = url.includes("unread-count",) ? { count: 2, } : { items: [ROW,], };
      return Promise.resolve({ ok: true, data: payload as T, status: 200, headers: new Headers(), },);
    };

    setFetch(fn,);
    expect((await listNotifications("tok",)).ok,).toBe(true,);
    expect(await getUnreadCount("tok",),).toEqual({ ok: true, count: 2, },);
    expect((await readAllNotifications("tok",)).ok,).toBe(true,);
    expect((await markNotificationRead("n-1", "tok",)).ok,).toBe(true,);
    expect((await deleteNotification("n-1", "tok",)).ok,).toBe(true,);

    expect(calls.map((call,) => `${call.options.method ?? "GET"} ${call.url}`),).toEqual([
      "GET http://localhost:3000/api/v1/notifications?unread=true",
      "GET http://localhost:3000/api/v1/notifications/unread-count",
      "PATCH http://localhost:3000/api/v1/notifications/read-all",
      "PATCH http://localhost:3000/api/v1/notifications/n-1",
      "DELETE http://localhost:3000/api/v1/notifications/n-1",
    ],);

    expect(calls[3]!.options.body,).toEqual({ read: true, },);
  });
});

const flush = (): Promise<void> => {
  const { promise, resolve, } = Promise.withResolvers<void>();
  setImmediate(resolve,);
  return promise;
};

describe("NotificationsOverlay", () => {
  it("loads items, arms delete behind D, and confirms only with y", async () => {
    const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      const payload = url.includes("unread-count",) ? { count: 1, } : { items: [ROW,], };
      return Promise.resolve({ ok: true, data: payload as T, status: 200, headers: new Headers(), },);
    };

    setFetch(fn,);
    const overlay = new NotificationsOverlay({ sessionToken: "tok", },);
    overlay.show();
    await overlay.refresh();
    expect(overlay.items.length,).toBe(1,);
    expect(overlay.unreadCount,).toBe(1,);
    expect(overlay.render(80,).join("\n",),).toContain("Quest updated",);

    overlay.handleInput("d",); // lowercase is inert: destructive key must be explicit
    expect(calls.some((call,) => call.options.method === "DELETE"),).toBe(false,);
    overlay.handleInput("D",);
    expect(overlay.pendingDeleteId,).toBe("n-1",);
    expect(overlay.status,).toContain("y: confirm",);
    expect(calls.some((call,) => call.options.method === "DELETE"),).toBe(false,);
    overlay.handleInput("y",);
    await flush();
    expect(
      calls.filter((call,) => call.url.endsWith("/api/v1/notifications/n-1",) && call.options.method === "DELETE")
        .length,
    ).toBe(1,);

    expect(overlay.dismiss(),).toBe(true,);
    expect(overlay.isVisible(),).toBe(false,);
  });

  it("cancels an armed delete with n or Esc without mutating", async () => {
    const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      const payload = url.includes("unread-count",) ? { count: 1, } : { items: [ROW,], };
      return Promise.resolve({ ok: true, data: payload as T, status: 200, headers: new Headers(), },);
    };

    setFetch(fn,);
    const overlay = new NotificationsOverlay({ sessionToken: "tok", },);
    overlay.show();
    await overlay.refresh();

    overlay.handleInput("D",);
    expect(overlay.capturesInput("\x1b",),).toBe(true,);
    overlay.handleInput("n",);
    expect(overlay.pendingDeleteId,).toBeNull();
    expect(overlay.status,).not.toContain("y: confirm",);

    overlay.handleInput("D",);
    overlay.handleInput("\x1b",);
    expect(overlay.pendingDeleteId,).toBeNull();
    expect(overlay.isVisible(),).toBe(true,);
    expect(calls.some((call,) => call.options.method === "DELETE"),).toBe(false,);
  });

  it("leaves Esc with the shell dismiss chain when no delete is armed", async () => {
    const fn = <T,>(url: string,): Promise<FetchResult<T>> => {
      const payload = url.includes("unread-count",) ? { count: 0, } : { items: [], };
      return Promise.resolve({ ok: true, data: payload as T, status: 200, headers: new Headers(), },);
    };

    setFetch(fn,);
    const overlay = new NotificationsOverlay({ sessionToken: "tok", },);
    overlay.show();
    await overlay.refresh();
    expect(overlay.capturesInput("\x1b",),).toBe(false,);
    expect(overlay.dismiss(),).toBe(true,);
  });

  it("keeps the selected notification visible past row 40", async () => {
    const rows = Array.from({ length: 60, }, (_, index,) => ({
      ...ROW,
      id: `n-${index}`,
      title: `row-${index}`,
    }),);

    const fn = <T,>(url: string,): Promise<FetchResult<T>> => {
      const payload = url.includes("unread-count",) ? { count: rows.length, } : { items: rows, };
      return Promise.resolve({ ok: true, data: payload as T, status: 200, headers: new Headers(), },);
    };

    setFetch(fn,);
    const overlay = new NotificationsOverlay({ sessionToken: "tok", },);
    overlay.show();
    await overlay.refresh();
    for (let index = 0; index < 45; index += 1) { overlay.handleInput("\x1b[B",); }
    expect(overlay.selected,).toBe(45,);
    const rendered = overlay.render(100,).join("\n",);
    expect(rendered,).toContain(">46. [quest] row-45",);
    expect(rendered,).not.toContain("row-0 ",);
  });

  it("marks all read and deletes through the awaited mutations", async () => {
    let items = [ROW,];
    const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      if (url.includes("read-all",) || options?.method === "DELETE") { items = []; }
      const payload = url.includes("unread-count",) ? { count: items.length, } : { items, };
      return Promise.resolve({ ok: true, data: payload as T, status: 200, headers: new Headers(), },);
    };

    setFetch(fn,);
    const overlay = new NotificationsOverlay({ sessionToken: "tok", },);
    await overlay.readAll();
    expect(items,).toEqual([],);
    await overlay.refresh();
    expect(overlay.items,).toEqual([],);
  });
});

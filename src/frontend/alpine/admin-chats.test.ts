// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import { adminChats, } from "./admin-chats";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock; showToast?: (...args: unknown[]) => void };
const originalFetch = g.apiFetch;
const originalToast = g.showToast;

const CHAT = {
  id: "c-1",
  name: "Test chat",
  type: "standard",
  is_pinned: "0",
  world_id: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
};

const LIST_BODY = { data: [CHAT,], total: 12, page: 1, pageSize: 50, };

let calls: { url: string; opts?: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

function freshHost() {
  const host = {
    ...adminChats,
    pageSize: 50,
    loadOverview: async () => {},
  };

  return host;
}

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  g.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  g.showToast = () => {};
},);

afterEach(() => {
  g.apiFetch = originalFetch;
  g.showToast = originalToast;
},);

test("loadChats stores rows and encodes search and type filters", async () => {
  handler = async () => Response.json(LIST_BODY,);
  const host = freshHost();
  host.chatPage = 3;
  host.chatSearch = "a b";
  host.chatTypeFilter = "standard";

  await host.loadChats();

  expect(calls[0]?.url,).toBe("/api/v1/admin/chats?page=3&pageSize=50&q=a%20b&type=standard",);
  expect(host.adminChats.length,).toBe(1,);
  expect(host.adminChats[0]?.id,).toBe("c-1",);
  expect(host.chatTotal,).toBe(12,);
  expect(host.loadingChats,).toBe(false,);
});

test("loadChats swallows a network failure and clears loading", async () => {
  handler = async () => {
    throw new Error("boom",);
  };

  const host = freshHost();
  host.adminChats = [];

  await host.loadChats();

  expect(host.adminChats.length,).toBe(0,);
  expect(host.loadingChats,).toBe(false,);
});

test("loadChats drops a stale response that resolves after a newer search", async () => {
  const gates: ((res: Response,) => void)[] = [];
  handler = () => {
    const { promise, resolve, } = Promise.withResolvers<Response>();
    gates.push(resolve,);
    return promise;
  };

  const host = freshHost();

  const first = host.loadChats();
  host.chatSearch = "newer";
  const second = host.loadChats();

  gates[1]?.(Response.json({ data: [{ ...CHAT, id: "c-2", },], total: 2, page: 1, pageSize: 50, },),);
  await second;
  expect(host.adminChats[0]?.id,).toBe("c-2",);
  expect(host.chatTotal,).toBe(2,);

  // The older request resolves last — its rows must be dropped.
  gates[0]?.(Response.json(LIST_BODY,),);
  await first;

  expect(host.adminChats[0]?.id,).toBe("c-2",);
  expect(host.chatTotal,).toBe(2,);
  expect(host.loadingChats,).toBe(false,);
});

test("searchChats and clearChatFilters reset the page and reload", async () => {
  handler = async () => Response.json(LIST_BODY,);
  const host = freshHost();
  host.chatPage = 4;

  host.searchChats();
  await host.loadChats();
  expect(calls.at(-1,)?.url,).toContain("page=1",);

  host.clearChatFilters();
  await host.loadChats();
  expect(calls.at(-1,)?.url,).toBe("/api/v1/admin/chats?page=1&pageSize=50",);
});

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import { adminUsers, } from "./admin-users";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock; showToast?: (...args: unknown[]) => void };
const originalFetch = g.apiFetch;
const originalToast = g.showToast;

const USER = {
  id: "u-1",
  username: "alice",
  display_name: "Alice",
  role: "user",
  status: "active",
  created_at: "2026-01-01T00:00:00Z",
  last_seen_at: null,
};

const LIST_BODY = { data: [USER,], total: 7, page: 1, pageSize: 50, };

let calls: { url: string; opts?: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

function freshHost() {
  const host = {
    ...adminUsers,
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

test("loadUsers stores rows and encodes search and status filters", async () => {
  handler = async () => Response.json(LIST_BODY,);
  const host = freshHost();
  host.userPage = 2;
  host.userSearch = "al";
  host.userStatusFilter = "active";

  await host.loadUsers();

  expect(calls[0]?.url,).toBe("/api/v1/admin/users?page=2&pageSize=50&q=al&status=active",);
  expect(host.users.length,).toBe(1,);
  expect(host.users[0]?.id,).toBe("u-1",);
  expect(host.userTotal,).toBe(7,);
  expect(host.loadingUsers,).toBe(false,);
});

test("loadUsers swallows a network failure and clears loading", async () => {
  handler = async () => {
    throw new Error("boom",);
  };

  const host = freshHost();
  host.users = [];

  await host.loadUsers();

  expect(host.users.length,).toBe(0,);
  expect(host.loadingUsers,).toBe(false,);
});

test("loadUsers drops a stale response that resolves after a newer search", async () => {
  const gates: ((res: Response,) => void)[] = [];
  handler = () => {
    const { promise, resolve, } = Promise.withResolvers<Response>();
    gates.push(resolve,);
    return promise;
  };

  const host = freshHost();

  const first = host.loadUsers();
  host.userSearch = "newer";
  const second = host.loadUsers();

  gates[1]?.(Response.json({ data: [{ ...USER, id: "u-2", },], total: 2, page: 1, pageSize: 50, },),);
  await second;
  expect(host.users[0]?.id,).toBe("u-2",);
  expect(host.userTotal,).toBe(2,);

  // The older request resolves last — its rows must be dropped.
  gates[0]?.(Response.json(LIST_BODY,),);
  await first;

  expect(host.users[0]?.id,).toBe("u-2",);
  expect(host.userTotal,).toBe(2,);
  expect(host.loadingUsers,).toBe(false,);
});

test("searchUsers and clearUserFilters reset the page and reload", async () => {
  handler = async () => Response.json(LIST_BODY,);
  const host = freshHost();
  host.userPage = 5;

  host.searchUsers();
  await host.loadUsers();
  expect(calls.at(-1,)?.url,).toContain("page=1",);

  host.clearUserFilters();
  await host.loadUsers();
  expect(calls.at(-1,)?.url,).toBe("/api/v1/admin/users?page=1&pageSize=50",);
});

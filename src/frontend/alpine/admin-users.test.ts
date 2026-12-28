// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import { adminUsers, } from "./admin-users";
import { t, } from "./i18n";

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

let toasts: { type: string; message: string }[] = [];

beforeEach(() => {
  calls = [];
  toasts = [];
  handler = async () => Response.json({},);
  g.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  g.showToast = (type, message,) => {
    toasts.push({ type: String(type,), message: String(message,), },);
  };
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
  expect(host.usersError,).toBe("Failed to load",);
});

test("loadUsers sets usersError on non-ok and clears it on retry", async () => {
  handler = async () => Response.json({ error: "nope", }, { status: 500, },);
  const host = freshHost();

  await host.loadUsers();
  expect(host.usersError,).toBe("Failed to load",);
  expect(host.loadingUsers,).toBe(false,);

  handler = async () => Response.json(LIST_BODY,);
  await host.loadUsers();
  expect(host.usersError,).toBe("",);
  expect(host.users.length,).toBe(1,);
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

test("goUsersPage moves the page and reloads it with the role filter", async () => {
  handler = async () => Response.json(LIST_BODY,);
  const host = freshHost();
  host.userRoleFilter = "admin";

  await host.goUsersPage(3,);

  expect(host.userPage,).toBe(3,);
  expect(calls.at(-1,)?.url,).toBe("/api/v1/admin/users?page=3&pageSize=50&role=admin",);
});

test("startEditRole opens the role editor on the user and cancelEditRole closes it", () => {
  const host = freshHost();

  host.startEditRole({ ...USER, role: "admin", },);

  expect(host.editRoleUserId,).toBe("u-1",);
  expect(host.editRoleValue,).toBe("admin",);

  host.cancelEditRole();

  expect(host.editRoleUserId,).toBe("",);
  expect(host.editRoleValue,).toBe("",);
});

test("saveRole does nothing while no user is being edited", async () => {
  const host = freshHost();

  await host.saveRole();

  expect(calls.length,).toBe(0,);
});

test("saveRole PATCHes the chosen role, closes the editor and reloads the users", async () => {
  handler = async (_url, opts,) => opts?.method === "PATCH" ? Response.json({ ok: true, },) : Response.json(LIST_BODY,);
  const host = freshHost();
  host.startEditRole({ ...USER, role: "admin", },);

  await host.saveRole();

  const patch = calls.find((call,) => call.opts?.method === "PATCH");
  expect(patch?.url,).toBe("/api/v1/admin/users/u-1/role",);
  expect(JSON.parse(patch!.opts!.body as string,),).toEqual({ role: "admin", },);
  expect(host.editRoleUserId,).toBe("",);
  expect(calls.at(-1,)?.url,).toBe("/api/v1/admin/users?page=1&pageSize=50",);
  expect(toasts,).toEqual([{ type: "success", message: t("toasts.roleUpdated",), },],);
});

test("saveRole shows the server's reason, or the generic failure, and keeps the editor open", async () => {
  const host = freshHost();
  host.startEditRole({ ...USER, role: "admin", },);

  handler = async () => Response.json({ error: "role is protected", }, { status: 403, },);
  await host.saveRole();
  expect(toasts.at(-1,),).toEqual({ type: "error", message: "role is protected", },);

  handler = async () => Response.json({}, { status: 500, },);
  await host.saveRole();
  expect(toasts.at(-1,),).toEqual({ type: "error", message: t("toasts.failed",), },);

  expect(host.editRoleUserId,).toBe("u-1",);
});

test("saveRole reports a network failure", async () => {
  handler = async () => {
    throw new Error("boom",);
  };

  const host = freshHost();
  host.startEditRole({ ...USER, },);

  await host.saveRole();

  expect(toasts.at(-1,),).toEqual({ type: "error", message: t("toasts.networkError",), },);
});

test("deleteUser does nothing until the deletion is confirmed", async () => {
  const host = freshHost();

  await host.deleteUser("u-1",);

  expect(calls.length,).toBe(0,);
});

test("deleteUser removes a confirmed user, reloads the list and the overview", async () => {
  handler = async (_url, opts,) =>
    opts?.method === "DELETE" ? new Response(null, { status: 204, },) : Response.json(LIST_BODY,);

  let overviewLoads = 0;
  const host = freshHost();
  host.confirmDeleteUser = "u-1";
  host.loadOverview = async () => {
    overviewLoads++;
  };

  await host.deleteUser("u-1",);

  expect(calls[0]?.url,).toBe("/api/v1/admin/users/u-1",);
  expect(calls[0]?.opts?.method,).toBe("DELETE",);
  expect(host.confirmDeleteUser,).toBe("",);
  expect(overviewLoads,).toBe(1,);
  expect(calls.at(-1,)?.url,).toBe("/api/v1/admin/users?page=1&pageSize=50",);
  expect(toasts,).toEqual([{ type: "success", message: t("toasts.userDeleted",), },],);
});

test("deleteUser shows the server's reason and keeps the confirmation when rejected", async () => {
  handler = async () => Response.json({ error: "cannot delete the last admin", }, { status: 409, },);
  const host = freshHost();
  host.confirmDeleteUser = "u-1";

  await host.deleteUser("u-1",);

  expect(toasts.at(-1,),).toEqual({ type: "error", message: "cannot delete the last admin", },);
  expect(host.confirmDeleteUser,).toBe("u-1",);
});

test("deleteUser reports a network failure", async () => {
  handler = async () => {
    throw new Error("boom",);
  };

  const host = freshHost();
  host.confirmDeleteUser = "u-1";

  await host.deleteUser("u-1",);

  expect(toasts.at(-1,),).toEqual({ type: "error", message: t("toasts.networkError",), },);
});

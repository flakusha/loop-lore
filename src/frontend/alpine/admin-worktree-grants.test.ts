// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import {
  type AdminWorktreeGrantsState,
  createAdminWorktreeGrants,
  type WorktreeGrant,
} from "./admin-worktree-grants";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock };
const originalFetch = g.apiFetch;

const GRANT: WorktreeGrant = {
  id: "g1",
  userId: "u1",
  worktreeRef: "wt-a",
  grantedBy: "admin1",
  grantedAt: "2026-01-01T00:00:00Z",
  expiresAt: null,
  revokedAt: null,
  revokedBy: null,
};

let calls: { url: string; opts?: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);
let state: AdminWorktreeGrantsState;

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  g.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  state = createAdminWorktreeGrants();
  state.selectedUserId = "u1";
},);

afterEach(() => {
  g.apiFetch = originalFetch;
},);

test("loadPickerUsers loads the bounded admin users list", async () => {
  handler = async () =>
    Response.json({
      data: [{
        id: "u1",
        username: "alice",
        display_name: null,
        role: "user",
        status: "active",
        created_at: "2026-01-01",
        last_seen_at: null,
      },],
      total: 1,
      page: 1,
      pageSize: 100,
    },);

  await state.loadPickerUsers();

  expect(calls[0]?.url,).toContain("/api/v1/admin/users?page=1&pageSize=100",);
  expect(state.pickerUsers,).toEqual([{ id: "u1", username: "alice", },],);
  expect(state.pickerTotal,).toBe(1,);
  expect(state.pickerPage,).toBe(1,);
  expect(state.loadingUsers,).toBe(false,);
});

test("goPickerPage fetches the next server page and clamps past the last", async () => {
  handler = async (url,) => {
    const page = new URL(String(url,), "http://x",).searchParams.get("page",);
    return Response.json({
      data: [{
        id: `u${page}`,
        username: `user${page}`,
        display_name: null,
        role: "user",
        status: "active",
        created_at: "2026-01-01",
        last_seen_at: null,
      },],
      total: 150,
      page: Number(page,),
      pageSize: 100,
    },);
  };

  state.pickerTotal = 150;

  await state.goPickerPage(2,);
  expect(calls[0]?.url,).toContain("/api/v1/admin/users?page=2&pageSize=100",);
  expect(state.pickerPage,).toBe(2,);
  expect(state.pickerUsers,).toEqual([{ id: "u2", username: "user2", },],);

  await state.goPickerPage(99,);
  expect(calls[1]?.url,).toContain("/api/v1/admin/users?page=2&pageSize=100",);
});

test("searchPickerUsers resets to page 1 and sends the encoded q", async () => {
  handler = async () => Response.json({ data: [], total: 0, page: 1, pageSize: 100, },);
  state.pickerPage = 3;
  state.pickerSearch = "al ice";

  await state.searchPickerUsers();

  expect(calls[0]?.url,).toBe("/api/v1/admin/users?page=1&pageSize=100&q=al%20ice",);
  expect(state.pickerPage,).toBe(1,);
});

test("paging away from the selected user clears the invisible selection", async () => {
  handler = async () =>
    Response.json({
      data: [{
        id: "u2",
        username: "bob",
        display_name: null,
        role: "user",
        status: "active",
        created_at: "2026-01-01",
        last_seen_at: null,
      },],
      total: 200,
      page: 2,
      pageSize: 100,
    },);

  state.grants = [GRANT,];
  state.pickerTotal = 200;

  await state.goPickerPage(2,);

  expect(state.selectedUserId,).toBe("",);
  expect(state.grants,).toEqual([],);
});

test("loadGrants lists audit rows including revoked and expired grants", async () => {
  const revoked = { ...GRANT, id: "g2", revokedAt: "2026-02-01T00:00:00Z", revokedBy: "admin1", };
  const expired = { ...GRANT, id: "g3", expiresAt: "2020-01-01T00:00:00Z", };
  handler = async () => Response.json({ data: { grants: [GRANT, revoked, expired,], }, },);

  await state.loadGrants();

  expect(state.grants.map((gr,) => gr.id),).toEqual(["g1", "g2", "g3",],);
  expect(state.grantState(GRANT,),).toBe("active",);
  expect(state.grantState(revoked,),).toBe("revoked",);
  expect(state.grantState(expired,),).toBe("expired",);
});

test("createGrant refuses without user or ref and sends no request", async () => {
  state.selectedUserId = "";
  state.worktreeRef = "wt-a";
  await state.createGrant();
  expect(state.error,).not.toBe("",);
  expect(calls.length,).toBe(0,);

  state.selectedUserId = "u1";
  state.worktreeRef = "  ";
  await state.createGrant();
  expect(calls.length,).toBe(0,);
});

test("createGrant POSTs user/ref with optional expiry, omits expiry when blank, reloads", async () => {
  handler = async (_url, opts,) => {
    if (opts?.method === "POST") { return Response.json({ data: { grant: GRANT, }, },); }
    expect(String(_url,),).toContain("/api/v1/admin/user-worktree-grants/u1",);
    return Response.json({ data: { grants: [GRANT,], }, },);
  };

  state.worktreeRef = "wt-a";

  await state.createGrant();

  const post = calls.find((c,) => c.opts?.method === "POST");
  expect(post?.url,).toBe("/api/v1/admin/user-worktree-grants",);
  const body = JSON.parse(String(post?.opts?.body,),) as Record<string, unknown>;
  expect(body.userId,).toBe("u1",);
  expect(body.worktreeRef,).toBe("wt-a",);
  expect("expiresAt" in body,).toBe(false,);
  expect(state.grants.length,).toBe(1,);
  expect(state.worktreeRef,).toBe("",);
  expect(state.error,).toBe("",);
});

test("createGrant sends an ISO expiresAt when the optional field is set", async () => {
  handler = async (_url, opts,) => {
    if (opts?.method === "POST") { return Response.json({ data: { grant: GRANT, }, },); }
    return Response.json({ data: { grants: [], }, },);
  };

  state.worktreeRef = "wt-a";
  state.expiresAtInput = "2027-01-02T03:04";

  await state.createGrant();

  const post = calls.find((c,) => c.opts?.method === "POST");
  const body = JSON.parse(String(post?.opts?.body,),) as { expiresAt?: string };
  expect(body.expiresAt,).toBe(new Date("2027-01-02T03:04",).toISOString(),);
});

test("createGrant surfaces the refusal code and message without clearing the list", async () => {
  handler = async () =>
    Response.json(
      { error: "worktree ref must be a single segment", code: "bad_request", },
      { status: 400, },
    );

  state.grants = [GRANT,];
  state.worktreeRef = "a/b";

  await state.createGrant();

  expect(state.error,).toContain("bad_request",);
  expect(state.error,).toContain("worktree ref must be a single segment",);
  expect(state.grants,).toEqual([GRANT,],);
  expect(state.creating,).toBe(false,);
});

test("revoke requires confirmation, DELETEs encoded user/ref, then reloads", async () => {
  handler = async (_url, opts,) => {
    if (opts?.method === "DELETE") { return Response.json({ data: { grant: GRANT, }, },); }
    return Response.json({ data: { grants: [], }, },);
  };

  await state.confirmRevoke();
  expect(calls.length,).toBe(0,);

  state.beginRevoke(GRANT,);
  expect(state.revokeTarget,).toBe(GRANT,);
  await state.confirmRevoke();

  const del = calls.find((c,) => c.opts?.method === "DELETE");
  expect(del?.url,).toBe("/api/v1/admin/user-worktree-grants/u1/wt-a",);
  expect(state.revokeTarget,).toBeNull();
  expect(state.message,).not.toBe("",);
});

test("cancelRevoke abandons the pending revoke without a request", async () => {
  state.beginRevoke(GRANT,);
  state.cancelRevoke();
  await state.confirmRevoke();
  expect(state.revokeTarget,).toBeNull();
  expect(calls.length,).toBe(0,);
});

test("failed revoke keeps the confirmation target and surfaces the refusal", async () => {
  handler = async () =>
    Response.json(
      { error: "no active grant", code: "bad_request", },
      { status: 400, },
    );

  state.beginRevoke(GRANT,);

  await state.confirmRevoke();

  expect(state.revokeTarget,).toBe(GRANT,);
  expect(state.error,).toContain("no active grant",);
  expect(state.revoking,).toBe(false,);
});

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import { type AdminIntegrityState, createAdminIntegrity, type IntegrityStatus, } from "./admin-integrity";
import { t, } from "./i18n";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock };
const originalFetch = g.apiFetch;

const SAFE: IntegrityStatus = {
  verdict: "fail",
  detail: "page 3 corrupt",
  checkedAt: "2026-12-16T00:00:00.000Z",
  uncleanShutdown: true,
  safeMode: true,
  safeModeReason: "integrity check failed",
};

const CLEAR: IntegrityStatus = { ...SAFE, verdict: "pass", detail: null, safeMode: false, safeModeReason: null, };

let calls: { url: string; opts?: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);
let state: AdminIntegrityState;

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  g.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  state = createAdminIntegrity();
},);

afterEach(() => {
  g.apiFetch = originalFetch;
},);

test("loadStatus publishes verdict, detail, check time, shutdown and safe-mode state", async () => {
  handler = async () => Response.json(SAFE,);
  await state.loadStatus();
  expect(calls[0]?.url,).toBe("/api/v1/admin/integrity/status",);
  expect(state.status,).toEqual(SAFE,);
  expect(state.loading,).toBe(false,);
  expect(state.error,).toBe("",);
});

test("loadStatus surfaces the server error on HTTP failure", async () => {
  handler = async () => Response.json({ error: "admins only", }, { status: 403, },);
  await state.loadStatus();
  expect(state.error,).toBe("admins only",);
  expect(state.status,).toBeNull();
});

test("acknowledgeRecovery POSTs acknowledged:true and refreshes the cleared state", async () => {
  state.status = SAFE;
  handler = async (url,) =>
    url.endsWith("/recover",)
      ? Response.json({ verdict: "pass", safeMode: false, },)
      : Response.json(CLEAR,);

  await state.acknowledgeRecovery();
  const post = calls.find((c,) => c.url.endsWith("/recover",));
  expect(post?.opts?.method,).toBe("POST",);
  expect(JSON.parse(String(post?.opts?.body,),),).toEqual({ acknowledged: true, },);
  expect(state.status?.safeMode,).toBe(false,);
  expect(state.status?.verdict,).toBe("pass",);
  expect(state.message,).toBe(t("admin.integrity.recovered",),);
  expect(state.busy,).toBe(false,);
});

test("a failing recheck (409) is shown without clearing safe mode", async () => {
  state.status = SAFE;
  handler = async () =>
    Response.json({ error: "Integrity still failing; safe mode retained: page 3 corrupt", }, { status: 409, },);

  await state.acknowledgeRecovery();
  expect(state.error,).toContain("still failing",);
  expect(state.status?.safeMode,).toBe(true,);
  expect(state.message,).toBe("",);
});

test("acknowledgeRecovery never POSTs while safe mode is inactive", async () => {
  state.status = CLEAR;
  await state.acknowledgeRecovery();
  expect(calls,).toEqual([],);
  const fresh = createAdminIntegrity();
  await fresh.acknowledgeRecovery();
  expect(calls,).toEqual([],);
});

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import { createCharacterOverridesPage, } from "./admin-character-overrides";
import { t, } from "./i18n";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock };
const originalFetch = g.apiFetch;

let handler: ApiFetchMock = async () => Response.json({},);
let calls: { url: string; opts?: RequestInit }[] = [];

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  g.apiFetch = async (url, opts,) => {
    calls.push({ url: String(url,), opts, },);
    const res = await handler(url, opts,);
    if (res.ok) { return res; }
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text,);
    } catch { /* plain-text error body */ }

    throw Object.assign(new Error(`HTTP ${res.status}`,), { status: res.status, body, },);
  };
},);

afterEach(() => {
  g.apiFetch = originalFetch;
},);

const row = {
  id: "ov-1",
  actor_id: "actor-1",
  admin_id: "admin-1",
  action: "restrict",
  visibility_override: null,
  license_override: null,
  reason: "spam",
  expires_at: null,
  created_at: "2026-01-01T00:00:00Z",
};

test("loadAll GETs the bare-array list endpoint", async () => {
  const page = createCharacterOverridesPage();
  handler = async () => Response.json([row,],);
  await page.loadAll();
  expect(calls.map((c,) => c.url),).toEqual(["/api/v1/admin/character-overrides",],);
  expect(page.ovOverrides,).toEqual([row,],);
  expect(page.ovBusy,).toBe(false,);
});

test("loadForActor GETs the trimmed actor overrides and is a no-op without an actor", async () => {
  const page = createCharacterOverridesPage();
  await page.loadForActor();
  expect(calls,).toEqual([],);
  page.ovActorId = " actor 1 ";
  handler = async () => Response.json([row,],);
  await page.loadForActor();
  expect(calls.map((c,) => c.url),).toEqual(["/api/v1/admin/actors/actor%201/overrides",],);
  expect(page.ovOverrides,).toEqual([row,],);
});

test("selectOverride picks the loaded row as detail and clears on unknown id", async () => {
  const page = createCharacterOverridesPage();
  page.ovOverrides = [row,];
  page.selectOverride("ov-1",);
  expect(page.ovSelected,).toEqual(row,);
  page.selectOverride("missing",);
  expect(page.ovSelected,).toBeNull();
});

test("createOverride POSTs actor-scoped body, omits empty optionals, reloads", async () => {
  const page = createCharacterOverridesPage();
  page.ovActorId = " actor-1 ";
  page.ovAction = " ban ";
  page.ovVisibility = "private";
  page.ovLicense = "";
  page.ovReason = " repeat spam ";
  page.ovExpiresAt = "";
  handler = async (url,) =>
    String(url,).includes("POST",) || String(url,).endsWith("/overrides",) && calls.length === 1
      ? Response.json({ id: "ov-2", }, { status: 201, },)
      : Response.json([row,],);

  await page.createOverride();
  expect(calls[0]?.url,).toBe("/api/v1/admin/actors/actor-1/overrides",);
  expect(calls[0]?.opts?.method,).toBe("POST",);
  expect(JSON.parse(String(calls[0]?.opts?.body,),),).toEqual({
    action: "ban",
    visibility_override: "private",
    reason: "repeat spam",
  },);

  expect(page.ovStatus,).toBe(t("admin.characterOverrides.created",),);
  expect(calls[1]?.url,).toBe("/api/v1/admin/actors/actor-1/overrides",);
  expect(page.ovOverrides,).toEqual([row,],);
});

test("createOverride is a no-op without an actor id", async () => {
  const page = createCharacterOverridesPage();
  await page.createOverride();
  expect(calls,).toEqual([],);
});

test("deleteOverride DELETEs by id, clears selection, reloads all", async () => {
  const page = createCharacterOverridesPage();
  page.ovOverrides = [row,];
  page.selectOverride("ov-1",);
  handler = async (url,) =>
    String(url,).includes("/character-overrides/ov-1",) && calls.length === 1
      ? Response.json({ ok: true, },)
      : Response.json([],);

  await page.deleteOverride("ov-1",);
  expect(calls[0]?.url,).toBe("/api/v1/admin/character-overrides/ov-1",);
  expect(calls[0]?.opts?.method,).toBe("DELETE",);
  expect(page.ovSelected,).toBeNull();
  expect(page.ovStatus,).toBe(t("admin.characterOverrides.deleted",),);
  expect(calls[1]?.url,).toBe("/api/v1/admin/character-overrides",);
});

test("server errors surface in ovError and clear busy", async () => {
  const page = createCharacterOverridesPage();
  handler = async () => Response.json({ message: "Forbidden", }, { status: 403, },);
  await page.loadAll();
  expect(page.ovError,).toBeTruthy();
  expect(page.ovBusy,).toBe(false,);
  expect(page.ovOverrides,).toEqual([],);
});

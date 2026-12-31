// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import { createAdminSdTemplates, } from "./admin-sd-templates";
import { t, } from "./i18n";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock; adminSdTemplates?: unknown };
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

test("factory is registered globally", () => {
  expect(g.adminSdTemplates,).toBe(createAdminSdTemplates,);
});

test("loadTemplates GETs the map and normalises rows sorted by id", async () => {
  handler = async () =>
    Response.json({
      zeta: { id: "zeta", name: "Z", content: "zc", description: "zd", },
      alpha: { name: "A", content: "ac", },
    },);

  const panel = createAdminSdTemplates();
  await panel.loadTemplates();
  expect(calls[0]?.url,).toBe("/api/v1/admin/sd-templates",);
  expect(panel.sdTemplates,).toEqual([
    { id: "alpha", name: "A", content: "ac", description: "", },
    { id: "zeta", name: "Z", content: "zc", description: "zd", },
  ],);

  expect(panel.sdBusy,).toBe(false,);
});

test("createTemplate refuses missing fields and overlong fields without a request", async () => {
  const panel = createAdminSdTemplates();
  panel.sdNewId = "  ";
  panel.sdNewName = "n";
  panel.sdNewContent = "c";
  await panel.createTemplate();
  expect(calls.length,).toBe(0,);
  expect(panel.sdError,).toBe(t("admin.sdTemplates.required",),);

  panel.sdNewId = "x".repeat(256,);
  await panel.createTemplate();
  expect(calls.length,).toBe(0,);
  expect(panel.sdError,).toBe(t("admin.sdTemplates.tooLong",),);
});

test("createTemplate POSTs the trimmed id/name, omits a blank description, clears and reloads", async () => {
  handler = async (_url, opts,) => {
    if (opts?.method === "POST") { return Response.json({ id: "tpl-1", },); }
    return Response.json({ "tpl-1": { id: "tpl-1", name: "N", content: "C", }, },);
  };

  const panel = createAdminSdTemplates();
  panel.sdNewId = " tpl-1 ";
  panel.sdNewName = " N ";
  panel.sdNewContent = "C";
  panel.sdNewDescription = "  ";
  await panel.createTemplate();

  const post = calls.find((c,) => c.opts?.method === "POST");
  expect(post?.url,).toBe("/api/v1/admin/sd-templates",);
  expect(JSON.parse(String(post?.opts?.body,),),).toEqual({ id: "tpl-1", name: "N", content: "C", },);
  expect(panel.sdNewId,).toBe("",);
  expect(panel.sdTemplates.length,).toBe(1,);
  expect(panel.sdStatus,).toBe(t("admin.sdTemplates.created",),);
});

test("createTemplate includes a non-blank description", async () => {
  handler = async (_url, opts,) => {
    if (opts?.method === "POST") { return Response.json({},); }
    return Response.json({},);
  };

  const panel = createAdminSdTemplates();
  panel.sdNewId = "t";
  panel.sdNewName = "n";
  panel.sdNewContent = "c";
  panel.sdNewDescription = "d";
  await panel.createTemplate();
  const post = calls.find((c,) => c.opts?.method === "POST");
  expect(JSON.parse(String(post?.opts?.body,),),).toEqual({
    id: "t",
    name: "n",
    content: "c",
    description: "d",
  },);
});

test("saveEdit PUTs to the encoded id, clears editing and reloads", async () => {
  handler = async (_url, opts,) => {
    if (opts?.method === "PUT") { return Response.json({},); }
    return Response.json({},);
  };

  const panel = createAdminSdTemplates();
  panel.beginEdit({ id: "a/b", name: "old", content: "oc", description: "od", },);
  panel.sdEditName = " new ";
  await panel.saveEdit();

  const put = calls.find((c,) => c.opts?.method === "PUT");
  expect(put?.url,).toBe("/api/v1/admin/sd-templates/a%2Fb",);
  expect(JSON.parse(String(put?.opts?.body,),),).toEqual({
    name: "new",
    content: "oc",
    description: "od",
  },);

  expect(panel.sdEditingId,).toBe("",);
  expect(panel.sdStatus,).toBe(t("admin.sdTemplates.updated",),);

  panel.beginEdit({ id: "a/b", name: "x", content: "y", description: "", },);
  panel.cancelEdit();
  expect(panel.sdEditingId,).toBe("",);
});

test("confirmDelete DELETEs the target after confirmation and reloads on 204", async () => {
  handler = async (_url, opts,) => {
    if (opts?.method === "DELETE") { return new Response(null, { status: 204, },); }
    return Response.json({},);
  };

  const panel = createAdminSdTemplates();
  await panel.confirmDelete();
  expect(calls.length,).toBe(0,);

  const row = { id: "tpl-1", name: "N", content: "C", description: "", };
  panel.beginDelete(row,);
  expect(panel.sdDeleteTarget,).toBe(row,);
  panel.cancelDelete();
  expect(panel.sdDeleteTarget,).toBeNull();

  panel.beginDelete(row,);
  await panel.confirmDelete();
  const del = calls.find((c,) => c.opts?.method === "DELETE");
  expect(del?.url,).toBe("/api/v1/admin/sd-templates/tpl-1",);
  expect(panel.sdDeleteTarget,).toBeNull();
  expect(panel.sdStatus,).toBe(t("admin.sdTemplates.deleted",),);
});

test("failed load surfaces the server message and clears busy", async () => {
  handler = async () => Response.json({ message: "boom", }, { status: 500, },);
  const panel = createAdminSdTemplates();
  await panel.loadTemplates();
  expect(panel.sdError,).toContain("boom",);
  expect(panel.sdTemplates,).toEqual([],);
  expect(panel.sdBusy,).toBe(false,);
});

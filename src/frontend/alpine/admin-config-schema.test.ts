// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import { createConfigSchemaPage, flattenConfigSchema, } from "./admin-config-schema";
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

const schemaBody = {
  properties: {
    server: {
      type: "object",
      properties: {
        port: { type: "integer", description: "HTTP port", },
        host: { type: "string", },
      },
    },
    auth: {
      type: "object",
      properties: {
        jwtSecret: { type: "string", },
        mode: { type: "string", enum: ["solo", "multi",], },
      },
    },
  },
  requires_restart_keys: ["server.port",],
  hot_apply_paths: ["auth.mode",],
};

const valuesBody = [
  { key: "default_provider", value: "openai", description: null, requires_restart: true, per_chat_overridable: true, },
  {
    key: "api_secret",
    value: "***REDACTED***",
    description: null,
    requires_restart: false,
    per_chat_overridable: false,
  },
];

test("flattenConfigSchema walks nested properties into dotted leaves with restart/hot-apply flags", () => {
  const fields = flattenConfigSchema(schemaBody,);
  expect(fields.map((f,) => f.path),).toEqual(["server.port", "server.host", "auth.jwtSecret", "auth.mode",],);
  expect(fields[0],).toMatchObject({
    type: "integer",
    description: "HTTP port",
    requiresRestart: true,
    hotApply: false,
  },);

  expect(fields[3],).toMatchObject({ enum: ["solo", "multi",], hotApply: true, },);
});

test("loadSchema GETs config-schema and stores flattened fields + flag lists", async () => {
  const page = createConfigSchemaPage();
  handler = async () => Response.json(schemaBody,);
  await page.loadSchema();
  expect(calls.map((c,) => c.url),).toEqual(["/api/v1/admin/config-schema",],);
  expect(page.csFields.map((f,) => f.path),).toContain("server.port",);
  expect(page.csRequiresRestartKeys,).toEqual(["server.port",],);
  expect(page.csHotApplyPaths,).toEqual(["auth.mode",],);
});

test("loadValues GETs system-config bare array", async () => {
  const page = createConfigSchemaPage();
  handler = async () => Response.json(valuesBody,);
  await page.loadValues();
  expect(calls.map((c,) => c.url),).toEqual(["/api/v1/admin/system-config",],);
  expect(page.csValues,).toEqual(valuesBody,);
});

test("saveValue PATCHes a canonical persisted key, clears draft, reloads, flags restart", async () => {
  const page = createConfigSchemaPage();
  page.csValues = valuesBody;
  page.csDrafts = { default_provider: "anthropic", };
  handler = async (_url, opts,) =>
    opts?.method === "PATCH"
      ? Response.json({ ok: true, requires_restart: true, },)
      : Response.json(valuesBody,);

  await page.saveValue("default_provider",);
  expect(calls[0]?.url,).toBe("/api/v1/admin/system-config",);
  expect(calls[0]?.opts?.method,).toBe("PATCH",);
  expect(JSON.parse(String(calls[0]?.opts?.body,),),).toEqual({ key: "default_provider", value: "anthropic", },);
  expect(page.csDrafts,).toEqual({},);
  expect(page.csRestartRequired,).toBe(true,);
  expect(page.csStatus,).toBe(t("admin.configSchema.restartRequired",),);
  expect(calls[1]?.url,).toBe("/api/v1/admin/system-config",);
});

test("saveValue is a no-op for non-canonical keys and redacted secrets", async () => {
  const page = createConfigSchemaPage();
  page.csValues = valuesBody;
  page.csDrafts = { invented_key: "x", api_secret: "leaked", };
  await page.saveValue("invented_key",);
  await page.saveValue("api_secret",);
  await page.saveValue("default_provider",);
  expect(calls,).toEqual([],);
  expect(page.isEditableKey("default_provider",),).toBe(true,);
  expect(page.isEditableKey("api_secret",),).toBe(false,);
  expect(page.isEditableKey("invented_key",),).toBe(false,);
});

test("server validation errors surface in csError", async () => {
  const page = createConfigSchemaPage();
  page.csValues = valuesBody;
  page.csDrafts = { default_provider: "x", };
  handler = async () => Response.json({ message: "Invalid default_provider", }, { status: 400, },);
  await page.saveValue("default_provider",);
  expect(page.csError,).toBeTruthy();
  expect(page.csBusy,).toBe(false,);
  expect(page.csDrafts,).toEqual({ default_provider: "x", },);
});

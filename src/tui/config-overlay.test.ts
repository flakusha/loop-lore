// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, it, } from "bun:test";
import type { ConfigMenuField, ConfigMenuSection, } from "../config/sections/menu";
import { safeFetch, } from "../utils";
import { ConfigOverlay, } from "./config-overlay";
import {
  coerceValue,
  type ConfigMenuPayload,
  editText,
  formatValue,
  loadConfigMenu,
  patchConfigMenuValue,
  setFetch,
} from "./config-overlay-api";

const FIELD: ConfigMenuField = {
  key: "app.name",
  label: "App name",
  type: "string",
  default: "",
  required: false,
  secret: false,
  restart: false,
  perChat: false,
  editable: true,
  scope: "user",
};

const SECTION: ConfigMenuSection = { key: "app", title: "Application", scope: "user", fields: [FIELD,], };
const PAYLOAD: ConfigMenuPayload = { role: "user", sections: [SECTION,], };

const originalFetch = safeFetch;
afterEach(() => {
  setFetch(originalFetch,);
},);

function settle(): Promise<void> {
  const { promise, resolve, } = Promise.withResolvers<void>();
  setTimeout(resolve, 0,);
  return promise;
}

describe("ConfigOverlay", () => {
  it("renders the role-filtered entries returned by the endpoint", async () => {
    const calls: string[] = [];
    setFetch(
      (async (url: string,) => {
        calls.push(String(url,),);
        return { ok: true, data: PAYLOAD, status: 200, headers: new Headers(), };
      }) as Parameters<typeof setFetch>[0],
    );

    const overlay = new ConfigOverlay({ sessionToken: "tok", },);
    overlay.open();
    await settle();

    const rendered = overlay.render(80,).join("\n",);
    expect(calls,).toEqual([expect.stringContaining("/api/v1/config-menu",),],);
    expect(rendered,).toContain("Application / App name",);
    expect(rendered,).not.toContain("Server / Port",);
  });

  it("PATCHes only the edited key and re-reads the catalog", async () => {
    const calls: { method: string; body?: unknown }[] = [];
    let value = "";
    setFetch(
      (async (_url: string, options?: { method?: string; body?: unknown },) => {
        const method = options?.method ?? "GET";
        calls.push({ method, body: options?.body, },);
        if (method === "PATCH") {
          value = "renamed";
          return { ok: true, data: { ok: true, key: "app.name", }, status: 200, headers: new Headers(), };
        }

        const field = { ...FIELD, default: value, };
        return {
          ok: true,
          data: { role: "user", sections: [{ ...SECTION, fields: [field,], },], },
          status: 200,
          headers: new Headers(),
        };
      }) as Parameters<typeof setFetch>[0],
    );

    const overlay = new ConfigOverlay({ sessionToken: "tok", },);
    overlay.open();
    await settle();
    overlay.handleInput("\r",);
    overlay.handleInput("r",);
    overlay.handleInput("\r",);
    await settle();
    await settle();

    expect(calls.map((call,) => call.method),).toEqual(["GET", "PATCH", "GET",],);
    expect(calls[1]!.body,).toEqual({ key: "app.name", value: "r", },);
    expect(overlay.render(80,).join("\n",),).toContain("renamed",);
  });

  it("surfaces server validation errors verbatim without re-reading", async () => {
    let gets = 0;
    setFetch(
      (async (_url: string, options?: { method?: string },) => {
        if ((options?.method ?? "GET") === "PATCH") {
          return {
            ok: false,
            error: Object.assign(new Error("bad request",), { body: { error: "value must be a number", }, },),
            status: 400,
            headers: new Headers(),
          };
        }

        gets += 1;
        return { ok: true, data: PAYLOAD, status: 200, headers: new Headers(), };
      }) as Parameters<typeof setFetch>[0],
    );

    const overlay = new ConfigOverlay({ sessionToken: "tok", },);
    overlay.open();
    await settle();
    overlay.handleInput("\r",);
    overlay.handleInput("x",);
    overlay.handleInput("\r",);
    await settle();

    expect(gets,).toBe(1,);
    expect(overlay.render(80,).join("\n",),).toContain("value must be a number",);
  });
});

describe("config-overlay-api", () => {
  const field = (type: ConfigMenuField["type"], secret = false,): ConfigMenuField => ({ ...FIELD, type, secret, });

  it("formats server values for display", () => {
    expect(formatValue(field("string",), "hello",),).toBe("hello",);
    expect(formatValue(field("string", true,), "hello",),).toBe("(secret)",);
    expect(formatValue(field("string",), undefined,),).toBe("(unset)",);
    expect(formatValue(field("string",), null,),).toBe("null",);
    expect(formatValue(field("number",), 42,),).toBe("42",);
    expect(formatValue(field("boolean",), true,),).toBe("true",);
    expect(formatValue(field("object",), { a: 1, },),).toBe('{"a":1}',);
  });

  it("seeds the editor with editable text only", () => {
    expect(editText(field("string",), "abc",),).toBe("abc",);
    expect(editText(field("string", true,), "abc",),).toBe("",);
    expect(editText(field("string",), undefined,),).toBe("",);
    expect(editText(field("string",), null,),).toBe("",);
    expect(editText(field("number",), 42,),).toBe("42",);
  });

  it("coerces the raw editor string by field type", () => {
    expect(coerceValue(field("boolean",), "true",),).toBe(true,);
    expect(coerceValue(field("boolean",), "1",),).toBe(true,);
    expect(coerceValue(field("boolean",), "false",),).toBe(false,);
    expect(coerceValue(field("number",), "42",),).toBe(42,);
    expect(coerceValue(field("number",), "abc",),).toBe("abc",);
    expect(coerceValue(field("array",), "[1,2]",),).toEqual([1, 2,],);
    expect(coerceValue(field("object",), '{"a":1}',),).toEqual({ a: 1, },);
    expect(coerceValue(field("object",), "not json",),).toBe("not json",);
    expect(coerceValue(field("string",), "raw",),).toBe("raw",);
  });

  it("maps fetch outcomes to the menu result", async () => {
    const calls: Array<{ url: string; options?: Record<string, unknown> }> = [];
    setFetch(
      (async (url: string, options?: Record<string, unknown>,) => {
        calls.push({ url, options, },);
        if (options?.method === "PATCH") {
          return { ok: true, data: { ok: true, key: "app.name", }, status: 200, headers: new Headers(), };
        }

        return {
          ok: false,
          error: Object.assign(new Error("nope",), { body: { error: "unknown key", }, },),
          status: 404,
          headers: new Headers(),
        };
      }) as Parameters<typeof setFetch>[0],
    );

    expect(await loadConfigMenu("tok",),).toEqual({ ok: false, error: "unknown key", status: 404, },);
    expect(await patchConfigMenuValue("app.name", "x", "tok",),).toEqual({
      ok: true,
      data: { ok: true, key: "app.name", },
    },);

    expect(calls[0]!.url,).toContain("/api/v1/config-menu",);
    expect(calls[1]!.options?.body,).toEqual({ key: "app.name", value: "x", },);
  });
});

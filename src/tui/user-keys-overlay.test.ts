// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** BYOK overlay: masked add form, delete-by-provider and secret-free output. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchFailure, FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import { setFetch, } from "./account-api";
import { UserKeysOverlay, } from "./user-keys-overlay";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];
const flush = (): Promise<void> => {
  const { promise, resolve, } = Promise.withResolvers<void>();
  setImmediate(resolve,);
  return promise;
};

function stub(result: (url: string, options: SafeFetchOptions,) => Promise<FetchResult<unknown>>,): void {
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      return result(url, options ?? {},) as Promise<FetchResult<T>>;
    },
  );
}

function type(overlay: UserKeysOverlay, text: string,): void {
  for (const char of text) { overlay.handleInput(char,); }
}

function failedWithBody(status: number, body: unknown,): Promise<FetchResult<never>> {
  const error = new Error(`HTTP ${status}: Bad Request`,) as FetchFailure;
  error.body = body;
  return Promise.resolve({ ok: false, error, status, headers: new Headers(), },);
}

afterEach(() => {
  setFetch(safeFetch,);
  calls.length = 0;
},);

describe("UserKeysOverlay", () => {
  it("lists providers without secrets and deletes the highlighted one", async () => {
    stub((_url, options,) =>
      Promise.resolve({
        ok: true,
        data: options.method === "DELETE"
          ? true
          : [{ provider_name: "openai", created_at: "2026-01-01", },],
        status: 200,
        headers: new Headers(),
      },)
    );

    const overlay = new UserKeysOverlay({ sessionToken: "tok", },);
    overlay.show();
    await flush();
    expect(overlay.render(70,).join("\n",),).toContain("openai",);

    overlay.handleInput("d",);
    await flush();
    expect(calls.some((call,) => call.options.method === "DELETE"),).toBe(false,);
    expect(overlay.render(70,).join("\n",),).toContain("Delete key for openai",);
    overlay.handleInput("y",);
    await flush();
    const deleted = calls.find((call,) => call.options.method === "DELETE")!;
    expect(deleted.url,).toContain("/user-api-keys/openai",);
    expect(overlay.render(70,).join("\n",),).not.toContain("api_key",);
    expect(overlay.render(70,).join("\n",),).toContain("a: add | d: delete",);
  });

  it("filters the key list with `/` typing mode; Esc exits and action letters work again", async () => {
    stub(() =>
      Promise.resolve({
        ok: true,
        data: [
          { provider_name: "openai", created_at: "2026-01-01", },
          { provider_name: "anthropic", created_at: "2026-01-02", },
        ],
        status: 200,
        headers: new Headers(),
      },)
    );

    const overlay = new UserKeysOverlay({ sessionToken: "tok", },);
    overlay.show();
    await flush();
    overlay.handleInput("/",);
    expect(overlay.isTyping(),).toBe(true,);
    expect(overlay.capturesInput("q",),).toBe(true,);
    type(overlay, "anth",);
    const filtered = overlay.render(70,).join("\n",);
    expect(filtered,).toContain("anthropic",);
    expect(filtered,).not.toContain("openai",);
    overlay.handleInput("\x1b",);
    expect(overlay.isTyping(),).toBe(false,);
    expect(overlay.capturesInput("q",),).toBe(false,);
    expect(overlay.render(70,).join("\n",),).toContain("openai",);
  });

  it("renders a loading row instead of the empty state while keys load", async () => {
    const pending = Promise.withResolvers<FetchResult<unknown>>();
    stub(() => pending.promise);
    const overlay = new UserKeysOverlay({ sessionToken: "tok", },);
    overlay.show();

    const loading = overlay.render(70,).join("\n",);
    expect(loading,).toContain("Loading keys…",);
    expect(loading,).not.toContain("No stored keys",);

    pending.resolve({ ok: true, data: [], status: 200, headers: new Headers(), },);
    await flush();
    await flush();
    expect(overlay.render(70,).join("\n",),).toContain("No stored keys",);
  });

  it("adds a masked key and never echoes it into a rendered row", async () => {
    stub((url, options,) =>
      Promise.resolve({
        ok: true,
        data: options.method === "POST"
          ? true
          : url.includes("/providers",)
          ? { providers: ["sdcpp",], }
          : [],
        status: 200,
        headers: new Headers(),
      },)
    );

    const overlay = new UserKeysOverlay({ sessionToken: "tok", },);
    overlay.show();
    await flush();
    overlay.handleInput("a",);
    overlay.handleInput("\r",);
    type(overlay, "sk-topsecret",);

    expect(overlay.render(70,).join("\n",),).not.toContain("sk-topsecret",);
    overlay.handleInput("\r",);
    await flush();
    await flush();

    expect(calls.find((call,) => call.options.method === "POST")!.options.body,).toEqual({
      name: "sdcpp",
      provider: "sdcpp",
      api_key: "sk-topsecret",
    },);

    const rows = overlay.render(70,).join("\n",);
    expect(rows,).not.toContain("sk-topsecret",);
    expect(rows,).toContain("Saved sdcpp",);
    expect(rows,).toContain("a: add | d: delete | r: refresh | Enter: pick | Esc: close",);
    expect(overlay.isTyping(),).toBe(false,);
  });

  it("Esc cancels the add form before the global dismiss chain", () => {
    stub(() => Promise.resolve({ ok: true, data: [], status: 200, headers: new Headers(), },));
    const overlay = new UserKeysOverlay({},);
    overlay.show();
    overlay.handleInput("a",);
    expect(overlay.capturesInput("\x1b",),).toBe(true,);
    overlay.handleInput("\x1b",);
    expect(overlay.isTyping(),).toBe(false,);
    expect(overlay.isVisible(),).toBe(true,);
    expect(overlay.dismiss(),).toBe(true,);
  });

  it("leaves Ctrl+C with the global shell while the add form is open", () => {
    stub(() => Promise.resolve({ ok: true, data: [], status: 200, headers: new Headers(), },));
    const overlay = new UserKeysOverlay({},);
    overlay.show();
    overlay.handleInput("a",);
    expect(overlay.capturesInput("\x03",),).toBe(false,);
    expect(overlay.capturesInput("x",),).toBe(true,);
  });

  it("surfaces a sanitized server reason on 400 without echoing the key", async () => {
    stub((url, options,) =>
      url.includes("/providers",)
        ? Promise.resolve({ ok: true, data: { providers: ["typo",], }, status: 200, headers: new Headers(), },)
        : options.method === "POST"
        ? failedWithBody(400, { error: "<b>Unknown provider</b>   typo", code: "UNKNOWN_PROVIDER", meta: {}, },)
        : Promise.resolve({ ok: true, data: [], status: 200, headers: new Headers(), },)
    );

    const overlay = new UserKeysOverlay({ sessionToken: "tok", },);
    overlay.show();
    await flush();
    overlay.handleInput("a",);
    overlay.handleInput("\r",);
    type(overlay, "sk-topsecret",);
    overlay.handleInput("\r",);
    await flush();
    await flush();

    const rows = overlay.render(70,).join("\n",);
    expect(rows,).toContain("Unknown provider typo",);
    expect(rows,).not.toContain("<b>",);
    expect(rows,).toContain("check F7 → Models for configured names",);
    expect(rows,).toContain("a: add | d: delete | r: refresh | Enter: pick | Esc: close",);
    expect(rows,).not.toContain("sk-topsecret",);
  });

  it("offers exactly the server provider names in the add form", async () => {
    stub((url,) =>
      Promise.resolve({
        ok: true,
        data: url.includes("/providers",) ? { providers: ["openai", "sdcpp",], } : [],
        status: 200,
        headers: new Headers(),
      },)
    );

    const overlay = new UserKeysOverlay({ sessionToken: "tok", },);
    overlay.show();
    await flush();
    overlay.handleInput("a",);
    const rows = overlay.render(70,).join("\n",);
    expect(rows,).toContain("openai",);
    expect(rows,).toContain("sdcpp",);
    expect(rows,).not.toContain("claude",);
  });

  it("cannot submit a provider that was not offered by the server", async () => {
    stub((url,) =>
      Promise.resolve({
        ok: true,
        data: url.includes("/providers",) ? { providers: ["openai",], } : [],
        status: 200,
        headers: new Headers(),
      },)
    );

    const overlay = new UserKeysOverlay({ sessionToken: "tok", },);
    overlay.show();
    await flush();
    overlay.handleInput("a",);
    type(overlay, "typo",);
    overlay.handleInput("\t",);
    type(overlay, "sk-topsecret",);
    overlay.handleInput("\r",);
    await flush();
    expect(calls.some((call,) => call.options.method === "POST"),).toBe(false,);
    expect(overlay.render(70,).join("\n",),).toContain("Provider and key are required",);
  });

  it("shows a bounded error and no options when the provider fetch fails", async () => {
    stub((url,) =>
      url.includes("/providers",)
        ? failedWithBody(500, { error: "<b>providers down</b>   try later", },)
        : Promise.resolve({ ok: true, data: [], status: 200, headers: new Headers(), },)
    );

    const overlay = new UserKeysOverlay({ sessionToken: "tok", },);
    overlay.show();
    await flush();
    overlay.handleInput("a",);
    const rows = overlay.render(70,).join("\n",);
    expect(rows,).toContain("providers down try later",);
    expect(rows,).not.toContain("<b>",);
    expect(rows,).not.toContain("No providers configured",);
  });

  it("handles an empty provider list without a crash", async () => {
    stub((url,) =>
      Promise.resolve({
        ok: true,
        data: url.includes("/providers",) ? { providers: [], } : [],
        status: 200,
        headers: new Headers(),
      },)
    );

    const overlay = new UserKeysOverlay({ sessionToken: "tok", },);
    overlay.show();
    await flush();
    overlay.handleInput("a",);
    expect(overlay.render(70,).join("\n",),).toContain("No providers configured",);
  });

  it("drops a stale pre-delete list response that lands after the delete reload", async () => {
    const keys = [{ provider_name: "openai", created_at: "2026-01-01", },];
    const oldList = Promise.withResolvers<FetchResult<unknown>>();
    let keysCalls = 0;
    stub((url, options,) => {
      if (options.method === "DELETE") {
        return Promise.resolve({ ok: true, data: true, status: 200, headers: new Headers(), },);
      }

      if (url.includes("/providers",)) {
        return Promise.resolve({ ok: true, data: { providers: ["openai",], }, status: 200, headers: new Headers(), },);
      }

      keysCalls += 1;
      // The refresh issued while the DELETE was still in flight returns the
      // pre-delete list and resolves last.
      if (keysCalls === 2) { return oldList.promise; }
      return Promise.resolve({ ok: true, data: keysCalls === 1 ? keys : [], status: 200, headers: new Headers(), },);
    },);

    const overlay = new UserKeysOverlay({ sessionToken: "tok", },);
    overlay.show();
    await flush();
    expect(overlay.render(70,).join("\n",),).toContain("openai",);

    overlay.handleInput("r",);
    await flush();
    overlay.handleInput("d",);
    overlay.handleInput("y",);
    await flush();
    oldList.resolve({ ok: true, data: keys, status: 200, headers: new Headers(), },);
    await flush();

    // "openai" still appears in the Deleted status line; the row must be gone.
    expect(overlay.render(70,).join("\n",),).not.toContain("2026-01-01",);
  });

  it("does not apply a list response that lands after hide()", async () => {
    const pending = Promise.withResolvers<FetchResult<unknown>>();
    stub((url,) => {
      if (url.includes("/providers",)) {
        return Promise.resolve({ ok: true, data: { providers: ["openai",], }, status: 200, headers: new Headers(), },);
      }

      return pending.promise;
    },);

    const overlay = new UserKeysOverlay({ sessionToken: "tok", },);
    overlay.show();
    await flush();
    overlay.hide();
    pending.resolve({
      ok: true,
      data: [{ provider_name: "openai", created_at: "2026-01-01", },],
      status: 200,
      headers: new Headers(),
    },);

    await flush();
    expect(overlay.isVisible(),).toBe(false,);

    const rendered = overlay.render(70,).join("\n",);
    expect(rendered,).not.toContain("openai",);
  });

  it("does not write a Deleted status after hide() during the post-delete refresh", async () => {
    const keys = [{ provider_name: "openai", created_at: "2026-01-01", },];
    const reload = Promise.withResolvers<FetchResult<unknown>>();
    let keysCalls = 0;
    stub((url, options,) => {
      if (options.method === "DELETE") {
        return Promise.resolve({ ok: true, data: true, status: 200, headers: new Headers(), },);
      }

      if (url.includes("/providers",)) {
        return Promise.resolve({ ok: true, data: { providers: ["openai",], }, status: 200, headers: new Headers(), },);
      }

      keysCalls += 1;
      if (keysCalls === 2) { return reload.promise; }
      return Promise.resolve({ ok: true, data: keys, status: 200, headers: new Headers(), },);
    },);

    const overlay = new UserKeysOverlay({ sessionToken: "tok", },);
    overlay.show();
    await flush();
    overlay.handleInput("d",);
    overlay.handleInput("y",);
    await flush();
    // hide() lands while the post-delete refresh is still in flight.
    overlay.hide();
    reload.resolve({ ok: true, data: [], status: 200, headers: new Headers(), },);
    await flush();

    const statusLine = overlay.render(70,).at(-1,) ?? "";
    expect(statusLine,).not.toContain("Deleted",);
  });

  it("arms d behind y and cancels with n or Esc without deleting", async () => {
    stub((_url, options,) =>
      Promise.resolve({
        ok: true,
        data: options.method === "DELETE"
          ? true
          : [{ provider_name: "openai", created_at: "2026-01-01", },],
        status: 200,
        headers: new Headers(),
      },)
    );

    const overlay = new UserKeysOverlay({ sessionToken: "tok", },);
    overlay.show();
    await flush();

    overlay.handleInput("d",);
    expect(calls.some((call,) => call.options.method === "DELETE"),).toBe(false,);
    expect(overlay.render(70,).join("\n",),).toContain("Delete key for openai?",);
    expect(overlay.capturesInput("\x1b",),).toBe(true,);

    overlay.handleInput("n",);
    expect(calls.some((call,) => call.options.method === "DELETE"),).toBe(false,);
    expect(overlay.render(70,).join("\n",),).not.toContain("Delete key for openai?",);
    expect(overlay.isVisible(),).toBe(true,);

    overlay.handleInput("d",);
    overlay.handleInput("\x1b",);
    expect(calls.some((call,) => call.options.method === "DELETE"),).toBe(false,);
    expect(overlay.isVisible(),).toBe(true,);

    overlay.handleInput("d",);
    overlay.handleInput("y",);
    await flush();
    expect(calls.filter((call,) => call.options.method === "DELETE").length,).toBe(1,);
    overlay.handleInput("y",);
    await flush();
    expect(calls.filter((call,) => call.options.method === "DELETE").length,).toBe(1,);
  });

  it("leaves Esc with the shell when unarmed and cannot arm delete on an empty list", async () => {
    stub((url,) =>
      Promise.resolve({
        ok: true,
        data: url.includes("/providers",) ? { providers: [], } : [],
        status: 200,
        headers: new Headers(),
      },)
    );

    const overlay = new UserKeysOverlay({ sessionToken: "tok", },);
    overlay.show();
    await flush();
    expect(overlay.capturesInput("\x1b",),).toBe(false,);
    overlay.handleInput("d",);
    overlay.handleInput("y",);
    await flush();
    expect(calls.some((call,) => call.options.method === "DELETE"),).toBe(false,);
    expect(overlay.render(70,).join("\n",),).not.toContain("Delete key for",);
    overlay.handleInput("d",);
    expect(overlay.capturesInput("\x1b",),).toBe(false,);
    expect(overlay.dismiss(),).toBe(true,);
  });
});

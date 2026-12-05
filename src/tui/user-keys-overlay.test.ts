// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** BYOK overlay: masked add form, delete-by-provider and secret-free output. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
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
    const deleted = calls.find((call,) => call.options.method === "DELETE")!;
    expect(deleted.url,).toContain("/user-api-keys/openai",);
    expect(overlay.render(70,).join("\n",),).not.toContain("api_key",);
  });

  it("adds a masked key and never echoes it into a rendered row", async () => {
    stub((_url, options,) =>
      Promise.resolve({
        ok: true,
        data: options.method === "POST" ? true : [],
        status: 200,
        headers: new Headers(),
      },)
    );

    const overlay = new UserKeysOverlay({ sessionToken: "tok", },);
    overlay.show();
    await flush();
    overlay.handleInput("a",);
    type(overlay, "sdcpp",);
    overlay.handleInput("\t",);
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
});

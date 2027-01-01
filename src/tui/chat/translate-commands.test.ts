// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the TUI translation commands and HTTP wrappers. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import {
  dispatchTranslateCommand,
  listTranslations,
  setFetch,
  TRANSLATE_COMMANDS,
  translateMessage,
} from "./translate-commands";
import type { ChatHost, ChatMessage, } from "./types";

/** Calls recorded by the injected client. */
const calls: Array<{ url: string; options: SafeFetchOptions }> = [];

/** Respond to every call with one shared payload. */
function stub(data: unknown,): void {
  const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url, options: options ?? {}, },);
    return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
  };

  setFetch(fn,);
}

/** Minimal host capturing transcript lines and errors. */
function makeHost(rows: ChatMessage[] = [],): ChatHost & { shown: string[]; errors: string[] } {
  const shown: string[] = [];
  const errors: string[] = [];
  const noop = (): void => {};
  return {
    requestRender: noop,
    chatId: "chat-1",
    messages: rows,
    isSending: false,
    sessionToken: undefined,
    sendTimeoutMs: 300_000,
    addMessage: (message: ChatMessage,) => shown.push(message.content,),
    setMessages: noop,
    scrollToBottom: noop,
    showTyping: noop,
    hideTyping: noop,
    showError: (message: string,) => errors.push(message,),
    shown,
    errors,
  };
}

/** Three transcript rows numbered 1..3 for stateless `<n>` selection. */
function transcript(): ChatMessage[] {
  return [
    { id: "m-1", role: "user", content: "first", },
    { id: "m-2", role: "assistant", content: "second", },
    { id: "m-3", role: "user", content: "third", },
  ];
}

afterEach(() => {
  calls.length = 0;
  setFetch(safeFetch,);
},);

describe("translate API wrappers", () => {
  it("pins the request shapes and URLs of both route families", async () => {
    stub([
      { locale: "de", content: "hallo", provider: "deepl", createdAt: "2026-01-01T00:00:00Z", },
    ],);

    const listed = await listTranslations("m-1", undefined,);
    expect(listed.ok,).toBe(true,);
    stub({ locale: "de", content: "hallo", provider: "deepl", createdAt: null, },);
    const translated = await translateMessage("m-1", "de-DE", "tok",);
    expect(translated.ok,).toBe(true,);

    expect(calls.map((call,) => `${call.options.method ?? "GET"} ${call.url}`),).toEqual([
      "GET http://localhost:3000/api/v1/messages/m-1/translations",
      "POST http://localhost:3000/api/v1/messages/m-1/translations",
    ],);

    expect(calls[1]!.options.body,).toEqual({ locale: "de-DE", },);
    expect(calls[1]!.options.auth,).toEqual({ sessionToken: "tok", },);
  });

  it("unwraps `{ data }` envelopes and reports HTTP failures", async () => {
    stub({ data: [{ locale: "fr", content: "bonjour", provider: null, createdAt: null, },], },);
    const listed = await listTranslations("m-2", undefined,);
    expect(listed,).toEqual({
      ok: true,
      data: [{ locale: "fr", content: "bonjour", provider: null, createdAt: null, },],
    },);

    setFetch(<T,>(_url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      return Promise.resolve({ ok: false, error: new Error("nope",), headers: new Headers(), },);
    },);

    const failed = await listTranslations("m-2", undefined,);
    expect(failed.ok,).toBe(false,);
  });
});

describe("dispatchTranslateCommand", () => {
  it("returns false for unowned commands", async () => {
    const host = makeHost(transcript(),);
    expect(await dispatchTranslateCommand(host, "/mem",),).toBe(false,);
    expect(await dispatchTranslateCommand(host, "/translatee 1 de",),).toBe(false,);
  });

  it("translates the nth transcript message via POST", async () => {
    stub({ locale: "de", content: "hallo", provider: "deepl", createdAt: null, },);
    const host = makeHost(transcript(),);
    const handled = await dispatchTranslateCommand(host, "/translate 2 de",);
    expect(handled,).toBe(true,);
    expect(calls[0]?.url,).toBe("http://localhost:3000/api/v1/messages/m-2/translations",);
    expect(calls[0]?.options.method,).toBe("POST",);
    expect(calls[0]?.options.body,).toEqual({ locale: "de", },);
    expect(host.shown,).toEqual(["[de] hallo",],);
    expect(host.errors,).toEqual([],);
  });

  it("reports provider skips without printing content", async () => {
    stub({ skipped: true, reason: "unsupported-language", locale: "de", },);
    const host = makeHost(transcript(),);
    const handled = await dispatchTranslateCommand(host, "/translate 1 de",);
    expect(handled,).toBe(true,);
    expect(host.shown,).toEqual(["Translation skipped (unsupported-language).",],);
  });

  it("lists stored variants via GET", async () => {
    stub([
      { locale: "de", content: "hallo", provider: "deepl", createdAt: null, },
      { locale: "fr", content: "salut", provider: null, createdAt: null, },
    ],);

    const host = makeHost(transcript(),);
    const handled = await dispatchTranslateCommand(host, "/translations 3",);
    expect(handled,).toBe(true,);
    expect(calls[0]?.url,).toBe("http://localhost:3000/api/v1/messages/m-3/translations",);
    expect(host.shown.join("\n",),).toContain("[de] hallo",);
    expect(host.shown.join("\n",),).toContain("[fr] salut",);
  });

  it("supports `/translate list <n>` as an alias", async () => {
    stub([],);
    const host = makeHost(transcript(),);
    const handled = await dispatchTranslateCommand(host, "/translate list 1",);
    expect(handled,).toBe(true,);
    expect(calls[0]?.url,).toBe("http://localhost:3000/api/v1/messages/m-1/translations",);
    expect(host.shown,).toEqual(["No stored translations for that message.",],);
  });

  it("rejects unsupported locales with an error before any fetch", async () => {
    stub({ unexpected: true, },);
    const host = makeHost(transcript(),);
    expect(await dispatchTranslateCommand(host, "/translate 2 xx",),).toBe(true,);
    expect(calls,).toEqual([],);
    expect(host.shown,).toEqual([],);
    expect(host.errors,).toHaveLength(1,);
    expect(host.errors[0],).toContain("Unsupported locale: xx",);
  });

  it("rejects malformed input with usage before any fetch", async () => {
    stub({ unexpected: true, },);
    const host = makeHost(transcript(),);
    for (const text of ["/translate", "/translate 2", "/translate x de", "/translations", "/translations x",]) {
      expect(await dispatchTranslateCommand(host, text,),).toBe(true,);
    }

    expect(calls,).toEqual([],);
    expect(host.errors.filter((error,) => error.startsWith("Usage:",)).length,).toBe(5,);
    expect(host.shown,).toEqual([],);
  });

  it("rejects out-of-range rows before any fetch", async () => {
    stub({ unexpected: true, },);
    const host = makeHost(transcript(),);
    expect(await dispatchTranslateCommand(host, "/translate 9 de",),).toBe(true,);
    expect(await dispatchTranslateCommand(host, "/translations 0",),).toBe(true,);
    expect(calls,).toEqual([],);
    expect(host.errors.length,).toBe(2,);
  });
});

describe("TRANSLATE_COMMANDS", () => {
  it("advertises both commands", () => {
    expect(TRANSLATE_COMMANDS.map((command,) => command.name),).toEqual(["translate", "translations",],);
  });
});

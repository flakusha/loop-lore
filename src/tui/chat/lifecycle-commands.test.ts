// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the TUI chat lifecycle commands and HTTP wrappers. */
import { afterEach, describe, expect, it, } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, } from "node:fs";
import os from "node:os";
import { join, } from "node:path";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import {
  archiveChat,
  dispatchLifecycleCommand,
  exportExtension,
  fetchChatExport,
  LIFECYCLE_COMMANDS,
  saveChatExport,
  setFetch,
  unarchiveChat,
} from "./lifecycle-commands";
import type { ChatHost, ChatMessage, } from "./types";

/** Calls recorded by the injected client. */
const calls: Array<{ url: string; options: SafeFetchOptions }> = [];

/** Respond to every call with one shared payload. */
function stub(data: unknown,): void {
  respond(() => data);
}

/** Respond to every call with a per-call payload decided by the recorder. */
function respond(fn: (call: { url: string; options: SafeFetchOptions },) => unknown,): void {
  const responder = fn;
  const impl = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    const call = { url, options: options ?? {}, };
    calls.push(call,);
    return Promise.resolve({ ok: true, data: responder(call,) as T, status: 200, headers: new Headers(), },);
  };

  setFetch(impl,);
}

/** Respond to every call with one failure. */
function fail(error: string,): void {
  const impl = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url, options: options ?? {}, },);
    return Promise.resolve({ ok: false, error: { message: error, }, },);
  };

  setFetch(impl,);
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

afterEach(() => {
  calls.length = 0;
  setFetch(safeFetch,);
},);

describe("lifecycle API wrappers", () => {
  it("pins the request shapes and URLs of every route", async () => {
    stub({ ok: true, chatId: "chat-1", },);
    await archiveChat("chat-1", undefined,);
    await unarchiveChat("chat-1", undefined,);
    await fetchChatExport("chat-1", "jsonl", undefined,);

    expect(calls.map((call,) => `${call.options.method ?? "GET"} ${call.url}`),).toEqual([
      "POST http://localhost:3000/api/v1/chats/chat-1/archive",
      "POST http://localhost:3000/api/v1/chats/chat-1/unarchive",
      "GET http://localhost:3000/api/v1/chats/chat-1/export?format=jsonl",
    ],);

    expect(calls[2]!.options.parseJson,).toBe(false,);
  });

  it("surfaces server errors to the caller", async () => {
    fail("HTTP 403",);
    const result = await archiveChat("chat-1", undefined,);
    expect(result,).toEqual({ ok: false, error: "HTTP 403", },);
  });

  it("maps export formats to file extensions", () => {
    expect(exportExtension("markdown",),).toBe("md",);
    expect(exportExtension("text",),).toBe("txt",);
    expect(exportExtension("json",),).toBe("json",);
    expect(exportExtension("jsonl",),).toBe("jsonl",);
    expect(exportExtension("html",),).toBe("html",);
  });
});

describe("saveChatExport", () => {
  it("writes the document to a chat-id-derived file and returns its path", async () => {
    const dir = mkdtempSync(join(os.tmpdir(), "lifecycle-test-",),);
    try {
      const file = await saveChatExport("# export", "chat/1:bad", "markdown", dir,);
      const expected = /loop-lore-chat-chat_1_bad-\d+\.md$/;
      expect(file.startsWith(dir,),).toBe(true,);
      expect(file,).toMatch(expected,);
      expect(readFileSync(file, "utf8",),).toBe("# export",);
    } finally {
      rmSync(dir, { recursive: true, force: true, },);
    }
  });
});

describe("dispatchLifecycleCommand", () => {
  it("registers the client-only command names", () => {
    expect(LIFECYCLE_COMMANDS.map((c,) => c.name),).toEqual(["archive", "unarchive", "export",],);
  });

  it("returns false for unowned commands and for missing chats", async () => {
    stub({ ok: true, },);
    expect(await dispatchLifecycleCommand(makeHost(), "/other",),).toBe(false,);
    const bare = makeHost();
    bare.chatId = null;
    expect(await dispatchLifecycleCommand(bare, "/export",),).toBe(false,);
    expect(calls,).toHaveLength(0,);
  });

  it("archives and prints the unarchive hint", async () => {
    stub({ ok: true, chatId: "chat-1", },);
    const host = makeHost();
    expect(await dispatchLifecycleCommand(host, "/archive",),).toBe(true,);
    expect(host.errors,).toEqual([],);
    expect(host.shown[0],).toContain("archived",);
    expect(host.shown[0],).toContain("/unarchive",);
  });

  it("reports archive failures via showError", async () => {
    fail("HTTP 403",);
    const host = makeHost();
    expect(await dispatchLifecycleCommand(host, "/archive",),).toBe(true,);
    expect(host.errors[0],).toBe("Archive failed: HTTP 403",);
  });

  it("unarchives successfully", async () => {
    stub({ ok: true, chatId: "chat-1", },);
    const host = makeHost();
    expect(await dispatchLifecycleCommand(host, "/unarchive",),).toBe(true,);
    expect(host.errors,).toEqual([],);
    expect(host.shown[0],).toContain("unarchived",);
  });

  it("exports the default format to a temp file and prints the path", async () => {
    respond(({ url, options, },) => {
      expect(url,).toContain("export?format=markdown",);
      expect(options.parseJson,).toBe(false,);
      return "# markdown export";
    },);

    const host = makeHost();
    expect(await dispatchLifecycleCommand(host, "/export",),).toBe(true,);
    expect(host.errors,).toEqual([],);
    expect(host.shown[0],).toMatch(/Export saved: .*loop-lore-chat-chat-1-\d+\.md \(17 bytes\)/,);
  });

  it("rejects unknown export formats with usage", async () => {
    stub("never fetched",);
    const host = makeHost();
    expect(await dispatchLifecycleCommand(host, "/export yaml",),).toBe(true,);
    expect(host.shown,).toEqual([],);
    expect(host.errors[0],).toContain("Usage: /export [markdown|json|jsonl|html|text]",);
    expect(calls,).toHaveLength(0,);
  });

  it("reports export fetch and save failures", async () => {
    fail("HTTP 404",);
    const host = makeHost();
    expect(await dispatchLifecycleCommand(host, "/export",),).toBe(true,);
    expect(host.errors[0],).toBe("Export failed: HTTP 404",);
  });
});

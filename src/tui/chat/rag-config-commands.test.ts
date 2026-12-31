// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the TUI RAG admin commands and HTTP wrappers. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch as setApiFetch, } from "./api";
import {
  dispatchRagCommand,
  getRagConfig,
  listRagDocuments,
  RAG_COMMANDS,
  reindexRagDocument,
  setFetch,
} from "./rag-config-commands";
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
  setApiFetch(fn,);
}

/** Minimal host capturing transcript lines and errors. */
function makeHost(chatId: string | null = "chat-1",): ChatHost & { shown: string[]; errors: string[] } {
  const shown: string[] = [];
  const errors: string[] = [];
  const noop = (): void => {};
  return {
    requestRender: noop,
    chatId,
    messages: [] as ChatMessage[],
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
  setApiFetch(safeFetch,);
},);

describe("rag API wrappers", () => {
  it("pins the request shapes and URLs of all three routes", async () => {
    stub({ topK: { default: 5, max: 20, }, queryRateLimit: { windowMs: 60_000, maxRequests: 30, }, },);
    await getRagConfig(undefined,);
    stub({ data: [], pagination: { total: 0, page: 1, pageSize: 20, }, },);
    await listRagDocuments({ chatId: "chat-1", }, undefined,);
    await listRagDocuments({ worldId: "world-1", }, undefined,);
    stub({ documentId: "doc-1", status: "ready", chunks: 3, embeddingIds: ["e1",], },);
    await reindexRagDocument("doc-1", undefined,);

    expect(calls.map((call,) => `${call.options.method ?? "GET"} ${call.url}`),).toEqual([
      "GET http://localhost:3000/api/v1/rag/config",
      "GET http://localhost:3000/api/v1/rag/documents?chatId=chat-1&page=1&pageSize=20",
      "GET http://localhost:3000/api/v1/rag/documents?worldId=world-1&page=1&pageSize=20",
      "POST http://localhost:3000/api/v1/rag/documents/doc-1/reindex",
    ],);
  });
});

describe("dispatchRagCommand", () => {
  it("renders the config limits", async () => {
    stub({ topK: { default: 5, max: 20, }, queryRateLimit: { windowMs: 60_000, maxRequests: 30, }, },);
    const host = makeHost();

    expect(await dispatchRagCommand(host, "/rag-config",),).toBe(true,);
    expect(host.shown.join("\n",),).toContain("topK default 5 (max 20)",);
    expect(host.shown.join("\n",),).toContain("30 per 60000ms",);
  });

  it("lists documents for the current chat scope by default", async () => {
    stub({
      data: [{ id: "doc-1", title: "Notes", status: "ready", chunkCount: 4, },],
      pagination: { total: 1, page: 1, pageSize: 20, },
    },);

    const host = makeHost();

    expect(await dispatchRagCommand(host, "/rag-docs",),).toBe(true,);
    expect(host.shown.join("\n",),).toContain("doc-1",);
    expect(calls[0]!.url,).toContain("chatId=chat-1",);
  });

  it("usage-errors /rag-docs without a chat or world arg", async () => {
    stub({},);
    const host = makeHost(null,);

    expect(await dispatchRagCommand(host, "/rag-docs",),).toBe(true,);
    expect(host.errors[0],).toContain("Usage: /rag-docs",);
    expect(calls,).toHaveLength(0,);
  });

  it("reindexes one document and reports chunk counts", async () => {
    stub({ documentId: "doc-1", status: "ready", chunks: 7, embeddingIds: ["e1", "e2",], },);
    const host = makeHost();

    expect(await dispatchRagCommand(host, "/rag-reindex doc-1",),).toBe(true,);
    expect(host.shown.join("\n",),).toContain("Reindexed doc-1: 7 chunks (2 embeddings",);
  });

  it("usage-errors /rag-reindex without exactly one id", async () => {
    stub({},);
    const host = makeHost();

    expect(await dispatchRagCommand(host, "/rag-reindex",),).toBe(true,);
    expect(await dispatchRagCommand(host, "/rag-reindex a b",),).toBe(true,);
    expect(host.errors,).toHaveLength(2,);
    expect(calls,).toHaveLength(0,);
  });

  it("ignores unowned commands", async () => {
    stub({},);
    const host = makeHost();

    expect(await dispatchRagCommand(host, "/rag-ask hello",),).toBe(false,);
    expect(await dispatchRagCommand(host, "/turn",),).toBe(false,);
  });

  it("advertises all three client commands", () => {
    expect(RAG_COMMANDS.map((c,) => c.name),).toEqual(["rag-config", "rag-docs", "rag-reindex",],);
  });
});

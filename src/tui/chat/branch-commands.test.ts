// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** `/branch delete` — DELETE-route wiring and the destructive-verb usage guard. */
import { afterEach, describe, expect, it, } from "bun:test";
import { deleteBranch, dispatchBranchCommand, } from "./branch-commands";
import type { ChatHost, } from "./types";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
},);

function stubFetch(status = 200,) {
  const calls: Array<{ url: string; method: string | undefined }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
    calls.push({ url: String(input,), method: init?.method, },);
    return new Response(
      JSON.stringify(status === 200 ? { data: { ok: true, deletedBranchId: "b-2", }, } : { error: "nope", },),
      { status, headers: { "Content-Type": "application/json", }, },
    );
  }) as typeof fetch;

  return calls;
}

function commandHost() {
  const state = { errors: [] as string[], messages: [] as { content: string }[], };
  const host = {
    chatId: "chat-1",
    sessionToken: "tok",
    showError(message: string,) {
      state.errors.push(message,);
    },
    addMessage(message: { content: string },) {
      state.messages.push(message,);
    },
  } as unknown as ChatHost;

  return { host, state, };
}

describe("deleteBranch", () => {
  it("DELETEs the branch route with encoded ids", async () => {
    const calls = stubFetch();
    const result = await deleteBranch({ chatId: "chat/1", branchId: "b/2", sessionToken: "tok", },);
    expect(result,).toEqual({ ok: true, data: { deletedBranchId: "b-2", }, },);
    expect(calls,).toEqual([{
      url: "http://localhost:3000/api/v1/chats/chat%2F1/branches/b%2F2",
      method: "DELETE",
    },],);
  });

  it("reports HTTP failures as errors", async () => {
    stubFetch(500,);
    const result = await deleteBranch({ chatId: "chat-1", branchId: "b-2", },);
    expect(result,).toEqual({ ok: false, error: "HTTP 500", },);
  });
});

describe("/branch delete", () => {
  it("requires a branch id before any request", async () => {
    const { host, state, } = commandHost();
    const calls = stubFetch();
    expect(await dispatchBranchCommand(host, "/branch delete",),).toBe(true,);
    expect(state.errors,).toEqual(["Usage: /branch delete <branchId>",],);
    expect(calls,).toEqual([],);
  });

  it("deletes the branch and shows the result row", async () => {
    const { host, state, } = commandHost();
    const calls = stubFetch();
    expect(await dispatchBranchCommand(host, "/branch delete b-2",),).toBe(true,);
    expect(state.messages[0]?.content,).toBe("Branch b-2 deleted.",);
    expect(calls[0]?.method,).toBe("DELETE",);
    expect(calls[0]?.url,).toContain("/api/v1/chats/chat-1/branches/b-2",);
  });
});

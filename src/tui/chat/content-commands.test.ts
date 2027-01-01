// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** `/tags`, `/face-anchor`, `/gif`, `/rag-docs` … dispatch + confirm gates. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch, } from "../content-api";
import { CONTENT_COMMANDS, dispatchContentCommand, } from "./content-commands";
import type { ChatHost, } from "./types";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];
let payload: unknown = null;
let failStatus: number | undefined;

/** Stub every content call with one envelope payload (or one refused status). */
function stub(next: unknown, status?: number,): void {
  calls.length = 0;
  payload = next;
  failStatus = status;
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      if (failStatus !== undefined) {
        return Promise.resolve({
          ok: false,
          error: Object.assign(new Error("refused",), { body: { error: "not configured", }, },),
          status: failStatus,
        },) as Promise<FetchResult<T>>;
      }

      return Promise.resolve({ ok: true, data: { data: payload, }, status: 200, headers: new Headers(), },) as Promise<
        FetchResult<T>
      >;
    },
  );
}

afterEach(() => {
  setFetch(safeFetch,);
  calls.length = 0;
  failStatus = undefined;
},);

function commandHost(chatId: string | null = "chat-1",) {
  const state = { errors: [] as string[], messages: [] as { content: string; role: string }[], };
  const host = {
    chatId,
    sessionToken: "tok",
    showError(message: string,) {
      state.errors.push(message,);
    },
    addMessage(message: { content: string; role: string },) {
      state.messages.push(message,);
    },
  } as unknown as ChatHost;

  return { host, state, };
}

describe("CONTENT_COMMANDS", () => {
  it("advertises every content verb", () => {
    expect(CONTENT_COMMANDS.map((c,) => c.name),).toEqual([
      "tags",
      "face-anchor",
      "matte",
      "review-queue",
      "gif",
      "rag-docs",
      "templates",
      "personas",
      "analytics",
      "proactive",
      "chains",
      "blog",
    ],);
  });

  it("ignores non-content commands", async () => {
    const { host, state, } = commandHost();
    stub(null,);
    expect(await dispatchContentCommand(host, "/branch list",),).toBe(false,);
    expect(state.messages,).toEqual([],);
    expect(calls,).toEqual([],);
  });
});

describe("dispatchContentCommand tags", () => {
  it("lists tags + propositions for an asset", async () => {
    const { host, state, } = commandHost();
    stub({ tags: [{ tag: "warm", scope: "user", },], },);
    // tags list consumes the stub; propositions call reuses the same payload shape fallback.
    stub({ tags: [{ tag: "warm", scope: "user", },], },);
    expect(await dispatchContentCommand(host, "/tags a1",),).toBe(true,);
    expect(state.messages[0]?.content,).toContain("warm (user)",);
    expect(calls.length,).toBe(2,);
  });

  it("global add needs confirm; with confirm it posts global scope", async () => {
    const { host, state, } = commandHost();
    stub({ tag: { tag: "hot", scope: "global", }, },);
    expect(await dispatchContentCommand(host, "/tags a1 add hot global",),).toBe(true,);
    expect(state.errors[0],).toContain("confirm",);
    expect(calls,).toEqual([],);

    expect(await dispatchContentCommand(host, "/tags a1 add hot global confirm",),).toBe(true,);
    expect(calls[0]?.options.method,).toBe("POST",);
    expect(calls[0]?.options.body,).toEqual({ tag: "hot", scope: "global", },);
    expect(state.messages[0]?.content,).toBe("Tag hot added.",);
  });

  it("remove always needs confirm", async () => {
    const { host, state, } = commandHost();
    stub(null,);
    await dispatchContentCommand(host, "/tags a1 remove warm",);
    expect(state.errors[0],).toContain("confirm",);
    expect(calls,).toEqual([],);

    await dispatchContentCommand(host, "/tags a1 remove warm confirm",);
    expect(calls[0]?.options.method,).toBe("DELETE",);
    expect(state.messages[0]?.content,).toBe("Tag warm removed.",);
  });
});

describe("dispatchContentCommand unavailable states", () => {
  it("face-anchor 503 renders inline, not as an error", async () => {
    const { host, state, } = commandHost();
    stub(null, 503,);
    await dispatchContentCommand(host, "/face-anchor a1",);
    expect(state.errors,).toEqual([],);
    expect(state.messages[0]?.content,).toContain("Face anchor unavailable",);
  });

  it("gif 501 renders inline, not as an error", async () => {
    const { host, state, } = commandHost();
    stub(null, 501,);
    await dispatchContentCommand(host, "/gif cats",);
    expect(state.errors,).toEqual([],);
    expect(state.messages[0]?.content,).toContain("GIF search unavailable",);
  });

  it("matte status renders the job status", async () => {
    const { host, state, } = commandHost();
    stub({ status: "running", },);
    await dispatchContentCommand(host, "/matte a1",);
    expect(state.messages[0]?.content,).toBe("Matte: running",);
  });
});

describe("dispatchContentCommand lists + destructive verbs", () => {
  it("review-queue renders flagged rows", async () => {
    const { host, state, } = commandHost();
    stub([{ assetId: "a1", state: "flagged", reason: "spam", },],);
    await dispatchContentCommand(host, "/review-queue",);
    expect(state.messages[0]?.content,).toContain("a1 flagged spam",);
    expect(calls[0]?.url,).toContain("/admin/asset-reviews",);
  });

  it("rag-docs delete <n> confirm resolves the nth row; without confirm it refuses", async () => {
    const { host, state, } = commandHost();
    stub({ documents: [{ id: "d1", title: "One", }, { id: "d2", title: "Two", },], },);
    await dispatchContentCommand(host, "/rag-docs delete 2",);
    expect(state.errors[0],).toContain("confirm",);
    expect(calls.length,).toBe(0,);

    await dispatchContentCommand(host, "/rag-docs delete 2 confirm",);
    expect(calls[0]?.url,).toContain("/rag/documents",);
    expect(calls[calls.length - 1]?.options.method,).toBe("DELETE",);
    expect(calls[calls.length - 1]?.url,).toContain("/rag/documents/d2",);
    expect(state.messages[0]?.content,).toBe("RAG document d2 deleted.",);
  });

  it("rag-docs reindex needs no confirm", async () => {
    const { host, state, } = commandHost();
    stub({ documents: [{ id: "d1", title: "One", },], },);
    await dispatchContentCommand(host, "/rag-docs reindex 1",);
    expect(calls[calls.length - 1]?.url,).toContain("/rag/documents/d1/reindex",);
    expect(state.messages[0]?.content,).toBe("RAG document d1 reindex queued.",);
  });

  it("templates/personas/blog/chains list rows", async () => {
    for (
      const [verb, listPayload, needle,] of [
        ["/templates", { templates: [{ id: "t1", name: "One", },], }, "One t1",],
        ["/personas", { personas: [{ id: "p1", name: "Ada", },], }, "Ada p1",],
        ["/blog", { posts: [{ id: "b1", title: "Hello", status: "published", },], }, "Hello published",],
        ["/chains", { chains: [{ id: "ch1", name: "Main", },], }, "Main ch1",],
      ] as const
    ) {
      const { host, state, } = commandHost();
      stub(listPayload,);
      expect(await dispatchContentCommand(host, verb,),).toBe(true,);
      expect(state.messages[0]?.content,).toContain(needle,);
    }
  });

  it("analytics renders scalar overview lines defensively", async () => {
    const { host, state, } = commandHost();
    stub({ chats: 3, nested: { deep: true, }, tags: ["a", "b",], },);
    await dispatchContentCommand(host, "/analytics",);
    expect(state.messages[0]?.content,).toContain("chats: 3",);
    expect(state.messages[0]?.content,).toContain("tags: 2 rows",);
  });
});

describe("dispatchContentCommand proactive + chains validate", () => {
  it("proactive without a chat is a usage error, no request", async () => {
    const { host, state, } = commandHost(null,);
    stub(null,);
    await dispatchContentCommand(host, "/proactive status",);
    expect(state.errors[0],).toContain("No active chat",);
    expect(calls,).toEqual([],);
  });

  it("proactive status lists configs for the chat", async () => {
    const { host, state, } = commandHost();
    stub({ configs: [{ actorId: "ac1", enabled: true, },], },);
    await dispatchContentCommand(host, "/proactive status",);
    expect(calls[0]?.url,).toContain("/proactive-messaging/configs?chatId=chat-1",);
    expect(state.messages[0]?.content,).toContain("ac1 enabled=true",);
  });

  it("chains validate without a graph prints usage (placeholder), with JSON validates", async () => {
    const { host, state, } = commandHost();
    stub({ ok: true, issues: [], },);
    await dispatchContentCommand(host, "/chains validate",);
    expect(state.messages[0]?.content,).toContain("Usage: /chains validate",);
    expect(calls,).toEqual([],);

    await dispatchContentCommand(host, '/chains validate {"1":{"class_type":"X"}}',);
    expect(state.messages[1]?.content,).toBe("Chain graph is valid.",);
    expect(calls[0]?.url,).toContain("/comfyui-builder/validate",);
  });
});

describe("dispatchContentCommand branch coverage", () => {
  it("covers tags usage, rename, dismiss and error branches", async () => {
    const { host, state, } = commandHost();
    stub(null,);
    await dispatchContentCommand(host, "/tags",);
    expect(state.errors.at(-1,),).toContain("Usage: /tags <assetId>",);
    await dispatchContentCommand(host, "/tags a1 add",);
    expect(state.errors.at(-1,),).toContain("Usage: /tags <assetId> add",);
    await dispatchContentCommand(host, "/tags a1 rename",);
    expect(state.errors.at(-1,),).toContain("Usage: /tags <assetId> rename",);
    await dispatchContentCommand(host, "/tags a1 rename old new global",);
    expect(state.errors.at(-1,),).toContain("confirm",);
    await dispatchContentCommand(host, "/tags a1 dismiss",);
    expect(state.errors.at(-1,),).toContain("Usage: /tags <assetId> dismiss",);

    stub({ tag: { tag: "new", }, },);
    await dispatchContentCommand(host, "/tags a1 rename old new",);
    expect(state.messages[0]?.content,).toBe("Tag old renamed to new.",);

    stub({},);
    await dispatchContentCommand(host, "/tags a1 dismiss prop",);
    expect(state.messages[1]?.content,).toBe("Proposition prop dismissed.",);

    stub(null, 500,);
    await dispatchContentCommand(host, "/tags a1",);
    expect(state.errors.at(-1,),).toContain("not configured",);
  });

  it("covers face-anchor, matte, gif and review-queue branch paths", async () => {
    const { host, state, } = commandHost();
    stub(null,);
    await dispatchContentCommand(host, "/face-anchor",);
    expect(state.errors.at(-1,),).toContain("Usage: /face-anchor",);
    await dispatchContentCommand(host, "/matte",);
    expect(state.errors.at(-1,),).toContain("Usage: /matte",);
    await dispatchContentCommand(host, "/gif",);
    expect(state.errors.at(-1,),).toContain("Usage: /gif",);

    stub(null, 400,);
    await dispatchContentCommand(host, "/face-anchor a1",);
    expect(state.errors.at(-1,),).toContain("not configured",);

    stub({ status: "queued", },);
    await dispatchContentCommand(host, "/matte a1 enqueue",);
    expect(state.messages[0]?.content,).toBe("Matte queued (queued).",);

    stub([{ title: "kitty", url: "https://x/cat.gif", },],);
    await dispatchContentCommand(host, "/gif cat",);
    expect(state.messages[1]?.content,).toContain("kitty",);

    stub([],);
    await dispatchContentCommand(host, "/review-queue",);
    expect(state.messages[2]?.content,).toBe("Review queue is empty.",);
  });

  it("covers rag-docs listing, config, bad row and list error", async () => {
    const { host, state, } = commandHost();
    stub({ documents: [{ id: "d1", title: "One", status: "ready", },], },);
    await dispatchContentCommand(host, "/rag-docs",);
    expect(state.messages[0]?.content,).toContain("1. One ready",);
    await dispatchContentCommand(host, "/rag-docs config",);
    expect(state.messages[1]?.content,).toContain("One ready",);

    stub({ documents: [], },);
    await dispatchContentCommand(host, "/rag-docs delete",);
    expect(state.errors.at(-1,),).toContain("Usage: /rag-docs delete",);
    await dispatchContentCommand(host, "/rag-docs reindex nope",);
    expect(state.errors.at(-1,),).toContain("Usage: /rag-docs reindex",);
    await dispatchContentCommand(host, "/rag-docs delete 3 confirm",);
    expect(state.errors.at(-1,),).toContain("No RAG document #3",);

    stub(null, 500,);
    await dispatchContentCommand(host, "/rag-docs",);
    expect(state.errors.at(-1,),).toContain("not configured",);
  });

  it("covers proactive check, chains validate issues and analytics fallbacks", async () => {
    const { host, state, } = commandHost();
    stub(null,);
    await dispatchContentCommand(host, "/proactive check",);
    expect(state.errors.at(-1,),).toContain("Usage: /proactive check",);

    stub({ shouldMessage: true, reason: "due", },);
    await dispatchContentCommand(host, "/proactive check ac1",);
    expect(state.messages[0]?.content,).toContain("shouldMessage=true — due",);

    stub({ configs: [], },);
    await dispatchContentCommand(host, "/proactive status",);
    expect(state.messages[1]?.content,).toBe("No proactive configs for this chat.",);

    stub(null,);
    await dispatchContentCommand(host, "/chains validate {not-json",);
    expect(state.errors.at(-1,),).toContain("Invalid graph JSON",);

    stub({ ok: false, issues: [{ kind: "missing", message: "bad node", },], },);
    await dispatchContentCommand(host, '/chains validate {"1":{}}',);
    expect(state.messages[2]?.content,).toContain("- missing: bad node",);

    stub(null, 503,);
    await dispatchContentCommand(host, "/analytics",);
    expect(state.messages[3]?.content,).toContain("Analytics unavailable",);
  });
});

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Dispatch tests for the RPG-world slash verbs (stubbed rpg-world-api fetch). */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch, } from "../rpg-world-api";
import { dispatchRpgWorldCommand, RPG_WORLD_COMMANDS, } from "./rpg-world-commands";
import type { ChatHost, ChatMessage, } from "./types";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];
const messages: ChatMessage[] = [];
const errors: string[] = [];

/** Route stubbed responses by URL substring. */
function stubAll(): void {
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      let data: unknown = {};
      if (url.endsWith("/chats/c1",)) { data = { world_id: "w1", }; }
      else if (url.includes("/participants",)) { data = [{ actor_id: "a1", impersonate_actor_id: "a9", },]; }
      else if (url.includes("/recipes",)) {
        data = { recipes: [{ id: "r1", name: "Tonic", discipline: "alchemy", tier: 1, },], };
      } else if (url.includes("/crafting-stations",)) {
        data = { stationDefs: [{ id: "d1", name: "Anvil", stationType: "forge", },], };
      } else if (url.endsWith("/craft",)) {
        data = { status: "success", quality: 7, outputItemId: "i2", outputQuantity: 1, };
      } else if (url.includes("/trade/balance",)) { data = { actorId: "a1", balance: 42, }; }
      else if (url.includes("/trade/history",)) {
        data = { history: [{ id: "t1", buyerActorId: "a1", sellerActorId: "a2", price: 5, currencyType: "gold", },], };
      } else if (url.includes("/trade/offers/o1/accept",)) { data = { ok: true, }; }
      else if (url.includes("/trade/offers/o1/cancel",)) { data = { ok: true, }; }
      else if (url.includes("/trade/offers",)) { data = { offers: [{ id: "o1", status: "pending", price: 5, },], }; }
      else if (url.includes("/shadow-notes/n1/reveal",)) { data = { ok: true, }; }
      else if (url.includes("/shadow-notes",)) {
        data = { items: [{ id: "n1", type: "foreshadowing", content: "secret", },], };
      } else if (url.includes("/whitenotes",)) { data = { items: [{ id: "w1n", type: "tone", content: "dark", },], }; }

      return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
    },
  );
}

function host(): ChatHost {
  return {
    requestRender: () => {},
    chatId: "c1",
    messages,
    isSending: false,
    sessionToken: "tok",
    sendTimeoutMs: 1000,
    addMessage: (m,) => {
      messages.push(m,);
    },
    setMessages: () => {},
    scrollToBottom: () => {},
    showTyping: () => {},
    hideTyping: () => {},
    showError: (e,) => {
      errors.push(e,);
    },
  } as ChatHost;
}

afterEach(() => {
  setFetch(safeFetch,);
  calls.length = 0;
  messages.length = 0;
  errors.length = 0;
},);

describe("dispatchRpgWorldCommand", () => {
  it("ignores unrelated text and handles /help-ish misses", async () => {
    stubAll();
    expect(await dispatchRpgWorldCommand(host(), "hello",),).toBe(false,);
    expect(await dispatchRpgWorldCommand(host(), "/dance",),).toBe(false,);
  });

  it("exposes descriptors", () => {
    expect(RPG_WORLD_COMMANDS.map((c,) => c.name),).toEqual([
      "recipes",
      "craft",
      "stations",
      "trade-balance",
      "trade-history",
      "offers",
      "gm-notes",
    ],);
  });

  it("lists recipes and stations for the chat world", async () => {
    stubAll();
    expect(await dispatchRpgWorldCommand(host(), "/recipes",),).toBe(true,);
    expect(messages.at(-1,)?.content,).toContain("Tonic",);
    expect(await dispatchRpgWorldCommand(host(), "/stations",),).toBe(true,);
    expect(messages.at(-1,)?.content,).toContain("Anvil",);
  });

  it("crafts with the impersonated actor and optional station", async () => {
    stubAll();
    expect(await dispatchRpgWorldCommand(host(), "/craft r1 s9",),).toBe(true,);
    const craft = calls.find((c,) => c.url.endsWith("/craft",));
    expect(craft?.options.body,).toEqual({ actorId: "a9", recipeId: "r1", stationInstanceId: "s9", },);
    expect(messages.at(-1,)?.content,).toContain("success",);
    expect(await dispatchRpgWorldCommand(host(), "/craft",),).toBe(true,);
    expect(errors.at(-1,),).toContain("Usage: /craft",);
  });

  it("reads trade balance/history and lists offers", async () => {
    stubAll();
    await dispatchRpgWorldCommand(host(), "/trade-balance a1",);
    expect(messages.at(-1,)?.content,).toContain("42",);
    await dispatchRpgWorldCommand(host(), "/trade-history a1",);
    expect(messages.at(-1,)?.content,).toContain("t1",);
    await dispatchRpgWorldCommand(host(), "/offers a1",);
    expect(messages.at(-1,)?.content,).toContain("o1",);
  });

  it("accepts and cancels offers, usage without offer id", async () => {
    stubAll();
    await dispatchRpgWorldCommand(host(), "/offers a1 accept o1",);
    expect(calls.some((c,) => c.url.includes("/offers/o1/accept",)),).toBe(true,);
    await dispatchRpgWorldCommand(host(), "/offers a1 cancel o1",);
    expect(calls.some((c,) => c.url.includes("/offers/o1/cancel",)),).toBe(true,);
    await dispatchRpgWorldCommand(host(), "/offers a1 accept",);
    expect(errors.at(-1,),).toContain("accept <offerId>",);
  });

  it("lists gm notes, adds, reveals, and gates delete on confirm", async () => {
    stubAll();
    await dispatchRpgWorldCommand(host(), "/gm-notes shadow",);
    expect(messages.at(-1,)?.content,).toContain("secret",);
    await dispatchRpgWorldCommand(host(), "/gm-notes white",);
    expect(messages.at(-1,)?.content,).toContain("dark",);
    await dispatchRpgWorldCommand(host(), "/gm-notes shadow add foreshadowing the bell tolls",);
    expect(
      calls.some((c,) =>
        c.options.method === "POST" && c.url.includes("/shadow-notes",) &&
        JSON.stringify(c.options.body,).includes("the bell tolls",)
      ),
    ).toBe(true,);

    await dispatchRpgWorldCommand(host(), "/gm-notes shadow reveal n1",);
    expect(calls.some((c,) => c.url.includes("/shadow-notes/n1/reveal",)),).toBe(true,);
    await dispatchRpgWorldCommand(host(), "/gm-notes shadow delete n1",);
    expect(errors.at(-1,),).toContain("confirm",);
    expect(calls.some((c,) => c.options.method === "DELETE"),).toBe(false,);
    await dispatchRpgWorldCommand(host(), "/gm-notes shadow delete n1 confirm",);
    expect(calls.some((c,) => c.options.method === "DELETE" && c.url.includes("/shadow-notes/n1",)),).toBe(true,);
    await dispatchRpgWorldCommand(host(), "/gm-notes white delete w1n confirm",);
    expect(calls.some((c,) => c.options.method === "DELETE" && c.url.includes("/whitenotes/w1n",)),).toBe(true,);
  });
});

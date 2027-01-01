// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the TUI RPG slice commands and HTTP wrappers. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import {
  acceptQuest,
  dispatchRpgCommand,
  getChatWorldId,
  listActorProfessions,
  listActorSkills,
  listQuests,
  progressQuest,
  resolveChatActorId,
  RPG_COMMANDS,
  setFetch,
} from "./rpg-commands";
import type { ChatHost, ChatMessage, } from "./types";

/** Calls recorded by the injected client. */
const calls: Array<{ url: string; options: SafeFetchOptions }> = [];

/** Route table: respond per URL substring; missing route fails the test. */
let routes: Record<string, unknown> = {};

/** Install one fetch stub answering every call from `routes`. */
function stub(table: Record<string, unknown>,): void {
  routes = table;
  const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url, options: options ?? {}, },);
    const longestFirst = [...Object.entries(routes,),].sort((a, b,) => b[0].length - a[0].length);
    for (const [needle, body,] of longestFirst) {
      if (url.includes(needle,)) {
        return Promise.resolve({ ok: true, data: body as T, status: 200, headers: new Headers(), },);
      }
    }

    return Promise.reject(new Error(`no stub route for ${url}`,),);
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

afterEach(() => {
  calls.length = 0;
  routes = {};
  setFetch(safeFetch,);
},);

describe("rpg API wrappers", () => {
  it("pins the request shapes and URLs of every route family", async () => {
    stub({
      "/worlds/w-1/quests": { data: [], total: 0, page: 1, pageSize: 50, },
      "/accept": { quest: { name: "Rats", }, accepted: true, },
      "/progress": { questName: "Rats", newProgress: 2, target: 3, completed: false, },
      "/professions/actors": { professions: [], },
      "/skills/actors": { skills: [], },
      "/chats/chat-1/participants": { data: [], },
      "/chats/chat-1": { world_id: "w-1", },
    },);

    const world = await getChatWorldId("chat-1", "tok",);
    expect(world,).toEqual({ ok: true, data: "w-1", },);
    const actor = await resolveChatActorId("chat-1", "tok",);
    expect(actor,).toEqual({ ok: true, data: null, },);
    await listQuests("w-1", "tok",);
    await acceptQuest("q-1", "a-1", "tok",);
    await progressQuest("q-1", 2, "chat-1", "tok",);
    await listActorProfessions("a-1", "w-1", "tok",);
    await listActorProfessions("a-1", null, "tok",);
    await listActorSkills("a-1", null, "tok",);

    const byUrl = calls.map((call,) => `${call.options.method ?? "GET"} ${call.url.replace(/^https?:\/\/[^/]+/, "",)}`);
    expect(byUrl,).toEqual([
      "GET /api/v1/chats/chat-1",
      "GET /api/v1/chats/chat-1/participants",
      "GET /api/v1/worlds/w-1/quests?page=1&pageSize=50",
      "POST /api/v1/quests/q-1/accept",
      "POST /api/v1/quests/q-1/progress",
      "GET /api/v1/rpg/professions/actors/a-1?worldId=w-1",
      "GET /api/v1/rpg/professions/actors/a-1",
      "GET /api/v1/rpg/skills/actors/a-1",
    ],);

    const acceptCall = calls.find((call,) => call.url.includes("/accept",));
    expect(acceptCall?.options.body,).toEqual({ assigneeActorId: "a-1", },);
    const progressCall = calls.find((call,) => call.url.includes("/progress",));
    expect(progressCall?.options.body,).toEqual({ delta: 2, chatId: "chat-1", },);
  });
});

describe("dispatchRpgCommand ownership", () => {
  it("returns false for unowned commands", async () => {
    expect(await dispatchRpgCommand(makeHost(), "/inventory",),).toBe(false,);
    expect(await dispatchRpgCommand(makeHost(), "quests",),).toBe(false,);
    expect(calls,).toEqual([],);
  });

  it("exports the command strip entries", () => {
    expect(RPG_COMMANDS.map((command,) => command.name),).toEqual(["quests", "quest", "professions", "skills",],);
  });

  it("rejects unknown subcommands without fetching", async () => {
    stub({
      "/worlds/w-1/quests": { data: [], total: 0, page: 1, pageSize: 50, },
      "/skills/actors": { skills: [], },
      "/chats/chat-1": { world_id: "w-1", },
    },);

    const host = makeHost();
    expect(await dispatchRpgCommand(host, "/quests bogus",),).toBe(true,);
    expect(await dispatchRpgCommand(host, "/skills foo",),).toBe(true,);
    expect(await dispatchRpgCommand(host, "/professions x",),).toBe(true,);
    expect(calls,).toEqual([],);
    expect(host.errors,).toEqual([
      "Usage: /quests accept <n> | /quests progress <n> [delta]",
      "Usage: /skills",
      "Usage: /professions",
    ],);
  });

  it("reports a missing active chat", async () => {
    const host = makeHost();
    host.chatId = null;
    expect(await dispatchRpgCommand(host, "/quests",),).toBe(true,);
    expect(host.errors,).toEqual(["RPG commands need an active chat.",],);
  });
});

describe("/quests slices", () => {
  it("lists world quests as numbered rows with the usage hint", async () => {
    stub({
      "/chats/chat-1": { world_id: "w-1", },
      "/worlds/w-1/quests": {
        data: [
          { id: "q-1".repeat(8,), name: "Rats", status: "offered", category: "kill", progress: 0, target: 5, },
          { id: "q-2".repeat(8,), name: "Escort", status: "active", category: "escort", progress: 2, target: 3, },
        ],
        total: 2,
        page: 1,
        pageSize: 50,
      },
      "/chats/chat-1/participants": { data: [{ actor_id: "a-1", display_name: "Hero", },], },
    },);

    const host = makeHost();
    expect(await dispatchRpgCommand(host, "/quests",),).toBe(true,);
    expect(host.shown[0],).toContain("Quests:",);
    expect(host.shown[0],).toContain("1. offered Rats — 0/5 [kill]",);
    expect(host.shown[0],).toContain("2. active Escort — 2/3 [escort]",);
    expect(host.shown[0],).toContain("/quests accept <n>",);
  });

  it("reports a world-less chat", async () => {
    stub({ "/chats/chat-1": {}, },);
    const host = makeHost();
    expect(await dispatchRpgCommand(host, "/quest",),).toBe(true,);
    expect(host.errors,).toEqual(["Quests require a chat with a world.",],);
  });

  it("accepts the numbered quest on behalf of the chat's actor", async () => {
    stub({
      "/chats/chat-1": { world_id: "w-1", },
      "/worlds/w-1/quests": {
        data: [{ id: "q-1", name: "Rats", status: "offered", category: "kill", progress: 0, target: 5, },],
        total: 1,
        page: 1,
        pageSize: 50,
      },
      "/chats/chat-1/participants": { data: [{ actor_id: "a-1", display_name: "Hero", },], },
      "/accept": { quest: { name: "Rats", }, accepted: true, },
    },);

    const host = makeHost();
    expect(await dispatchRpgCommand(host, "/quests accept 1",),).toBe(true,);
    expect(host.shown,).toEqual(["Quest accepted: Rats",],);
    const acceptCall = calls.find((call,) => call.url.endsWith("/accept",));
    expect(acceptCall?.options.body,).toEqual({ assigneeActorId: "a-1", },);
  });

  it("progresses the numbered quest by the given delta", async () => {
    stub({
      "/chats/chat-1": { world_id: "w-1", },
      "/worlds/w-1/quests": {
        data: [{ id: "q-1", name: "Rats", status: "active", category: "kill", progress: 3, target: 5, },],
        total: 1,
        page: 1,
        pageSize: 50,
      },
      "/chats/chat-1/participants": { data: [{ actor_id: "a-1", display_name: "Hero", },], },
      "/progress": { questName: "Rats", newProgress: 5, target: 5, completed: true, },
    },);

    const host = makeHost();
    expect(await dispatchRpgCommand(host, "/quests progress 1 2",),).toBe(true,);
    expect(host.shown,).toEqual(["Quest complete: Rats",],);
    const progressCall = calls.find((call,) => call.url.endsWith("/progress",));
    expect(progressCall?.options.body,).toEqual({ delta: 2, chatId: "chat-1", },);
  });

  it("rejects an out-of-range selection", async () => {
    stub({
      "/chats/chat-1": { world_id: "w-1", },
      "/worlds/w-1/quests": { data: [], total: 0, page: 1, pageSize: 50, },
      "/chats/chat-1/participants": { data: [{ actor_id: "a-1", display_name: "Hero", },], },
    },);

    const host = makeHost();
    expect(await dispatchRpgCommand(host, "/quests accept 4",),).toBe(true,);
    expect(host.errors[0],).toContain("Usage: /quests accept <n>",);
    expect(calls.some((call,) => call.url.includes("/accept",)),).toBe(false,);
  });
});

describe("/professions and /skills slices", () => {
  it("lists the actor's professions with level, title and xp", async () => {
    stub({
      "/chats/chat-1": { world_id: "w-1", },
      "/chats/chat-1/participants": { data: [{ actor_id: "a-1", display_name: "Hero", },], },
      "/professions/actors": {
        professions: [
          { discipline: "smithing", level: 4, experience: 210, title: "journeyman", },
        ],
      },
    },);

    const host = makeHost();
    expect(await dispatchRpgCommand(host, "/professions",),).toBe(true,);
    expect(host.shown[0],).toContain("Professions:",);
    expect(host.shown[0],).toContain("1. smithing — journeyman, level 4 (210 xp)",);
    const profCall = calls.find((call,) => call.url.includes("/professions/actors",));
    expect(profCall?.url,).toContain("worldId=w-1",);
  });

  it("renders the skill summary with category counts and locked markers", async () => {
    stub({
      "/chats/chat-1": { world_id: "w-1", },
      "/chats/chat-1/participants": { data: [{ actor_id: "a-1", display_name: "Hero", },], },
      "/skills/actors": {
        skills: [
          { name: "Swordplay", category: "combat", level: 3, xp: 90, proficiency: "apprentice", isLocked: false, },
          { name: "Lockpicking", category: "stealth", level: 1, xp: 0, proficiency: "novice", isLocked: true, },
        ],
      },
    },);

    const host = makeHost();
    expect(await dispatchRpgCommand(host, "/skills",),).toBe(true,);
    expect(host.shown[0],).toContain("Skills (combat: 1, stealth: 1):",);
    expect(host.shown[0],).toContain("1. Swordplay — apprentice, level 3 (90 xp) [combat]",);
    expect(host.shown[0],).toContain("[locked] Lockpicking — novice",);
  });

  it("scopes progression queries to the impersonated actor", async () => {
    stub({
      "/chats/chat-1": { world_id: "w-1", },
      "/chats/chat-1/participants": {
        data: [
          { actor_id: "a-1", display_name: "Hero", impersonate_actor_id: "a-9", },
          { actor_id: "a-2", display_name: "Rival", },
        ],
      },
      "/professions/actors": { professions: [], },
    },);

    const host = makeHost();
    expect(await dispatchRpgCommand(host, "/professions",),).toBe(true,);
    const profCall = calls.find((call,) => call.url.includes("/professions/actors",));
    expect(profCall?.url,).toContain("/actors/a-9",);
  });

  it("reports a chat with no participants", async () => {
    stub({
      "/chats/chat-1": { world_id: "w-1", },
      "/chats/chat-1/participants": { data: [], },
    },);

    const host = makeHost();
    expect(await dispatchRpgCommand(host, "/skills",),).toBe(true,);
    expect(host.errors,).toEqual(["No character in this chat.",],);
  });
});

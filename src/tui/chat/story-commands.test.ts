// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** `/story*` dispatch tests with the story-api fetch seam stubbed. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch, } from "./story-api";
import { dispatchStoryCommand, seedStoryConfigDraft, STORY_COMMANDS, } from "./story-commands";
import type { ChatHost, } from "./types";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];
let responder: (url: string,) => unknown = () => ({ ok: true, });

/** Stub safeFetch: records calls, answers via `responder(url)`. */
function stubFetch(): void {
  calls.length = 0;
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      return Promise.resolve({
        ok: true,
        data: responder(url,),
        status: 200,
        headers: new Headers(),
      },) as Promise<FetchResult<T>>;
    },
  );
}

afterEach(() => {
  setFetch(safeFetch,);
  calls.length = 0;
},);

function commandHost(chatId: string | null = "chat-1",) {
  const state = { errors: [] as string[], messages: [] as { content: string }[], };
  const host = {
    chatId,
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

describe("STORY_COMMANDS", () => {
  it("declares story, story-narrate and story-configure descriptors", () => {
    expect(STORY_COMMANDS.map((c,) => c.name),).toEqual([
      "story",
      "story-narrate",
      "story-configure",
    ],);
  });
});

describe("seedStoryConfigDraft", () => {
  it("seeds strategy/maxTurns/thresholds from a chat detail over defaults", () => {
    expect(seedStoryConfigDraft({
      turn_strategy: "initiative",
      max_turns: 8,
      gm_config: JSON.stringify({ qualityThresholds: { accept: 90, }, },),
    },),).toEqual({
      turnStrategy: "initiative",
      maxTurns: 8,
      qualityThresholds: { accept: 90, regenerate: 40, escalate: 40, maxRegenerations: 3, },
    },);
  });

  it("falls back to defaults for missing or malformed detail fields", () => {
    expect(seedStoryConfigDraft({ gm_config: "{nope", },).qualityThresholds,).toEqual({
      accept: 70,
      regenerate: 40,
      escalate: 40,
      maxRegenerations: 3,
    },);

    expect(seedStoryConfigDraft({},).turnStrategy,).toBe("round_robin",);
  });
});

describe("dispatchStoryCommand", () => {
  it("ignores unowned commands", async () => {
    stubFetch();
    const { host, state, } = commandHost();
    expect(await dispatchStoryCommand(host, "/branch list",),).toBe(false,);
    expect(state.errors,).toEqual([],);
    expect(calls,).toHaveLength(0,);
  });

  it("requires an active chat for owned commands", async () => {
    stubFetch();
    const { host, state, } = commandHost(null,);
    expect(await dispatchStoryCommand(host, "/story",),).toBe(true,);
    expect(state.errors[0],).toContain("No active chat",);
    expect(calls,).toHaveLength(0,);
  });

  it("/story shows the state snapshot", async () => {
    stubFetch();
    responder = () => ({ chatId: "chat-1", currentTurn: 3, isPaused: true, isComplete: false, });
    const { host, state, } = commandHost();

    expect(await dispatchStoryCommand(host, "/story",),).toBe(true,);
    expect(calls[0]?.url,).toContain("/api/v1/chats/chat-1/story/state",);
    expect(state.messages[0]?.content,).toContain("Turn 3",);
    expect(state.messages[0]?.content,).toContain("paused",);
  });

  it("/story pause|resume|step|escalate hit their routes", async () => {
    stubFetch();
    responder = (url,) =>
      url.includes("/step",)
        ? { turnId: "t9", actorId: "a1", decision: null, response: null, }
        : url.includes("/gm/escalate",)
        ? { ok: true, turnId: "t9", status: "escalated", }
        : { ok: true, isPaused: url.includes("/pause",), };

    const { host, state, } = commandHost();

    await dispatchStoryCommand(host, "/story pause",);
    await dispatchStoryCommand(host, "/story resume",);
    await dispatchStoryCommand(host, "/story step",);
    await dispatchStoryCommand(host, "/story escalate",);

    expect(calls.map((c,) => c.url),).toEqual([
      expect.stringContaining("/api/v1/chats/chat-1/story/pause",),
      expect.stringContaining("/api/v1/chats/chat-1/story/resume",),
      expect.stringContaining("/api/v1/chats/chat-1/story/step",),
      expect.stringContaining("/api/v1/chats/chat-1/gm/escalate",),
    ],);

    expect(state.messages,).toHaveLength(4,);
  });

  it("/story with an unknown action shows usage and sends nothing", async () => {
    stubFetch();
    const { host, state, } = commandHost();
    await dispatchStoryCommand(host, "/story frobnicate",);
    expect(state.errors[0],).toContain("Unknown story action",);
    expect(calls,).toHaveLength(0,);
  });

  it("/story-narrate requires text, then POSTs it", async () => {
    stubFetch();
    const { host, state, } = commandHost();

    await dispatchStoryCommand(host, "/story-narrate",);
    expect(state.errors[0],).toContain("Usage: /story-narrate",);
    expect(calls,).toHaveLength(0,);

    await dispatchStoryCommand(host, "/story-narrate The door creaks open.",);
    expect(calls[0]?.url,).toContain("/api/v1/chats/chat-1/story/narration",);
    expect(calls[0]?.options.body,).toEqual({ text: "The door creaks open.", },);
    expect(state.messages[0]?.content,).toContain("Narration injected",);
  });

  it("/story-configure with no args reports the seeded config (info only)", async () => {
    stubFetch();
    responder = () => ({
      turn_strategy: "hybrid",
      max_turns: 15,
      gm_config: JSON.stringify({ qualityThresholds: { accept: 66, }, },),
    });

    const { host, state, } = commandHost();

    await dispatchStoryCommand(host, "/story-configure",);

    expect(calls,).toHaveLength(1,);
    expect(state.messages[0]?.content,).toContain("hybrid",);
    expect(state.messages[0]?.content,).toContain("accept=66",);
  });

  it("/story-configure <strategy> [maxTurns] POSTs the FULL seeded draft", async () => {
    stubFetch();
    responder = (url,) =>
      url.includes("/story/configure",)
        ? { ok: true, }
        : {
          turn_strategy: "round_robin",
          max_turns: 99,
          gm_config: JSON.stringify({ qualityThresholds: { escalate: 12, }, },),
        };

    const { host, state, } = commandHost();

    await dispatchStoryCommand(host, "/story-configure quest_driven 20",);

    expect(calls,).toHaveLength(2,);
    expect(calls[1]?.url,).toContain("/api/v1/chats/chat-1/story/configure",);
    expect(calls[1]?.options.body,).toEqual({
      turnStrategy: "quest_driven",
      maxTurns: 20,
      qualityThresholds: { accept: 70, regenerate: 40, escalate: 12, maxRegenerations: 3, },
    },);

    expect(state.messages[0]?.content,).toContain("Story configured",);
  });

  it("/story-configure rejects a non-positive maxTurns without posting", async () => {
    stubFetch();
    responder = () => ({ turn_strategy: "hybrid", max_turns: null, gm_config: null, });
    const { host, state, } = commandHost();

    await dispatchStoryCommand(host, "/story-configure hybrid 0",);

    expect(state.errors[0],).toContain("Usage: /story-configure",);
    expect(calls,).toHaveLength(1,);
  });
});

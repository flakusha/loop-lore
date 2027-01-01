// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Direct wire tests for every story-api export (stubbed safeFetch seam). */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import * as api from "./story-api";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];
let failStatus: number | undefined;

/** Stub a bare-payload success while recording calls. */
function stub(payload: unknown,): void {
  calls.length = 0;
  failStatus = undefined;
  api.setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      if (failStatus !== undefined) {
        return Promise.resolve({
          ok: false,
          error: new Error("refused",),
          status: failStatus,
        },) as Promise<FetchResult<T>>;
      }

      return Promise.resolve({
        ok: true,
        data: payload,
        status: 200,
        headers: new Headers(),
      },) as Promise<FetchResult<T>>;
    },
  );
}

afterEach(() => {
  api.setFetch(safeFetch,);
  calls.length = 0;
  failStatus = undefined;
},);

const DRAFT = {
  turnStrategy: "scene_based",
  maxTurns: 12,
  qualityThresholds: { accept: 80, regenerate: 30, escalate: 25, maxRegenerations: 2, },
};

describe("story-api reads", () => {
  it("loadStoryState GETs the state snapshot with auth", async () => {
    stub({ chatId: "c1", currentTurn: 4, isPaused: true, isComplete: false, },);
    expect(await api.loadStoryState({ chatId: "c/1", sessionToken: "tok", },),).toEqual({
      ok: true,
      data: { chatId: "c1", currentTurn: 4, isPaused: true, isComplete: false, },
    },);

    expect(calls[0]?.url,).toContain("/api/v1/chats/c%2F1/story/state",);
    expect(calls[0]?.options.auth,).toEqual({ sessionToken: "tok", },);
  });

  it("loadStoryChatDetail GETs the bare chat detail", async () => {
    stub({ turn_strategy: "hybrid", max_turns: 9, gm_config: "{}", },);
    const result = await api.loadStoryChatDetail({ chatId: "c1", },);
    expect(result.ok,).toBe(true,);
    expect(calls[0]?.url,).toContain("/api/v1/chats/c1",);
    expect(calls[0]?.options.method,).toBe("GET",);
  });

  it("unwraps a { data } envelope when present", async () => {
    stub({ data: { chatId: "c1", currentTurn: 1, isPaused: false, isComplete: false, }, },);
    const result = await api.loadStoryState({ chatId: "c1", },);
    expect(result.ok ? result.data.currentTurn : -1,).toBe(1,);
  });
});

describe("story-api configure", () => {
  it("buildStoryConfigureBody sends only the four known threshold keys", () => {
    expect(api.buildStoryConfigureBody({
      ...DRAFT,
      qualityThresholds: { ...DRAFT.qualityThresholds, coherence: 1, } as never,
    },),).toEqual(DRAFT,);
  });

  it("buildStoryConfigureBody omits an unset maxTurns instead of sending null", () => {
    const body = api.buildStoryConfigureBody({ ...DRAFT, maxTurns: null, },);
    expect(body,).not.toHaveProperty("maxTurns",);
    expect(body.turnStrategy,).toBe("scene_based",);
  });

  it("configureStory POSTs the full draft to /story/configure", async () => {
    stub({ ok: true, },);
    expect(await api.configureStory({ chatId: "c1", draft: DRAFT, sessionToken: "tok", },),).toEqual({
      ok: true,
      data: { ok: true, },
    },);

    expect(calls[0]?.url,).toContain("/api/v1/chats/c1/story/configure",);
    expect(calls[0]?.options.method,).toBe("POST",);
    expect(calls[0]?.options.body,).toEqual(DRAFT,);
  });
});

describe("story-api actions", () => {
  it("pause/resume POST their routes", async () => {
    stub({ ok: true, isPaused: true, },);
    await api.pauseStory({ chatId: "c1", },);
    expect(calls[0]?.url,).toContain("/api/v1/chats/c1/story/pause",);
    expect(calls[0]?.options.method,).toBe("POST",);

    stub({ ok: true, isPaused: false, },);
    await api.resumeStory({ chatId: "c1", },);
    expect(calls[0]?.url,).toContain("/api/v1/chats/c1/story/resume",);
  });

  it("stepStory POSTs an empty body to /story/step", async () => {
    stub({ turnId: "t1", actorId: "a1", decision: null, response: "hi", },);
    const result = await api.stepStory({ chatId: "c1", },);
    expect(result.ok ? result.data.turnId : "",).toBe("t1",);
    expect(calls[0]?.url,).toContain("/api/v1/chats/c1/story/step",);
    expect(calls[0]?.options.body,).toEqual({},);
  });

  it("injectStoryNarration POSTs {text} to /story/narration", async () => {
    stub({ ok: true, },);
    await api.injectStoryNarration({ chatId: "c1", text: "The door creaks.", },);
    expect(calls[0]?.url,).toContain("/api/v1/chats/c1/story/narration",);
    expect(calls[0]?.options.body,).toEqual({ text: "The door creaks.", },);
  });

  it("escalateStory POSTs to /gm/escalate (not /story/escalate)", async () => {
    stub({ ok: true, turnId: "t1", status: "escalated", },);
    await api.escalateStory({ chatId: "c1", },);
    expect(calls[0]?.url,).toContain("/api/v1/chats/c1/gm/escalate",);
    expect(calls[0]?.url,).not.toContain("/story/escalate",);
  });

  it("surfaces HTTP failures as ok:false with status", async () => {
    stub(null,);
    failStatus = 404;
    expect(await api.loadStoryState({ chatId: "gone", },),).toEqual({
      ok: false,
      error: "HTTP 404",
      status: 404,
    },);
  });
});

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * VnPromptRow: option-number resolution, reset staleness, the no-chat refresh
 * guard, load-error surfacing and the answer double-fire guard. The network
 * shapes are covered by vn-prompts.test.ts.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import type { ChatMessage, } from "./types";
import { type VnPromptHost, VnPromptRow, } from "./vn-prompt-row";
import { setFetch as setVnFetch, type VnPrompt, } from "./vn-prompts";

const PROMPT: VnPrompt = {
  id: "p1",
  kind: "choice",
  text: "Pick one",
  options: [
    { id: "o1", text: "Left", },
    { id: "o2", text: "Right", },
  ],
};

function makeHost(overrides: Partial<VnPromptHost> = {},): VnPromptHost {
  return {
    chatId: null,
    sessionToken: undefined,
    vnSceneIndex: 0,
    transcriptLines: [],
    typingRow: null,
    streamRow: null,
    scrollToBottom() {},
    showError() {},
    addMessage(_message: ChatMessage,) {},
    ...overrides,
  };
}

const realFetch = safeFetch;
afterEach(() => {
  setVnFetch(realFetch,);
},);

/** Release a gated request: payload resolves ok, `reject` fails it. */
type Release = (payload: unknown, reject?: boolean,) => void;

/** One manually released request, keyed by URL pattern. */
interface Gate {
  promise: Promise<unknown>;
  release: Release;
}

type GateKey = "choices" | "questions" | "select" | "answer";

/** Which gate a URL opens: the list reads or the decision POSTs. */
function pattern(url: string,): GateKey {
  // The decision POSTs end in the verb; the list reads do not.
  if (url.endsWith("/select",)) { return "select"; }
  if (url.endsWith("/answer",)) { return "answer"; }
  if (url.includes("/vn-choices",)) { return "choices"; }
  return "questions";
}

function openGate(): Gate {
  const { promise, resolve, } = Promise.withResolvers<unknown>();
  const release: Release = (payload, reject,) => {
    if (reject) {
      resolve({ ok: false, error: new Error("transport failed",), },);
      return;
    }

    resolve(payload,);
  };

  return { promise, release, };
}

/** A fetch stub whose replies are released manually per queued gate. */
function gatedFetch(gates: Record<GateKey, Gate[]>,): void {
  const fn = <T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    const next = gates[pattern(url,)]?.shift();
    if (next === undefined) { return Promise.reject(new Error(`unexpected fetch: ${url}`,),); }
    return next.promise.then((payload,): FetchResult<T> => {
      if (payload !== null && typeof payload === "object" && "ok" in payload) {
        return payload as FetchResult<T>;
      }

      return { ok: true, data: payload as T, status: 200, headers: new Headers(), };
    },);
  };

  setVnFetch(fn,);
}

describe("VnPromptRow", () => {
  it("resolves a bare option number to its prompt and option", () => {
    const row = new VnPromptRow();
    row.prompts = [PROMPT,];
    expect(row.resolve("2",),).toEqual({ number: 2, prompt: PROMPT, option: PROMPT.options[1]!, },);
    expect(row.resolve("0",),).toBeUndefined();
    expect(row.resolve("3",),).toBeUndefined();
    expect(row.resolve("x",),).toBeUndefined();
  });

  it("reset drops the cards so their numbers stop resolving", () => {
    const row = new VnPromptRow();
    row.prompts = [PROMPT,];
    row.reset();
    expect(row.prompts,).toEqual([],);
    expect(row.resolve("1",),).toBeUndefined();
  });

  it("refresh without a chat makes no request and keeps the block empty", async () => {
    const row = new VnPromptRow();
    await row.refresh(makeHost(),);
    expect(row.prompts,).toEqual([],);
  });

  it("a load that goes stale after dismiss never renders or errors", async () => {
    const choices = openGate();
    const gates: Record<GateKey, Gate[]> = {
      choices: [choices,],
      questions: [],
      select: [],
      answer: [],
    };

    gatedFetch(gates,);
    const row = new VnPromptRow();
    const errors: string[] = [];
    const host = makeHost({ chatId: "chat-1", showError: (m,) => errors.push(m,), },);

    const pending = row.refresh(host,);
    row.reset();
    choices.release({ choices: [PROMPT,], },);
    await pending;

    expect(row.prompts,).toEqual([],);
    expect(host.transcriptLines,).toEqual([],);
    expect(errors,).toEqual([],);
  });

  it("a load failure on a current chat surfaces through the host error channel", async () => {
    const choices = openGate();
    const questions = openGate();
    const gates: Record<GateKey, Gate[]> = {
      choices: [choices,],
      questions: [questions,],
      select: [],
      answer: [],
    };

    gatedFetch(gates,);
    const row = new VnPromptRow();
    const errors: string[] = [];
    const host = makeHost({ chatId: "chat-1", showError: (m,) => errors.push(m,), },);

    const pending = row.refresh(host,);
    choices.release(undefined, true,);
    questions.release({ questions: [], },);
    await pending;

    expect(errors.length,).toBe(1,);
    expect(errors[0],).toContain("VN prompt load failed",);
    expect(row.prompts,).toEqual([],);
  });

  it("ignores keys while a decision is in flight and re-arms on failure", async () => {
    const firstPost = openGate();
    const retryPost = openGate();
    const retryChoices = openGate();
    const retryQuestions = openGate();
    const gates: Record<GateKey, Gate[]> = {
      select: [firstPost, retryPost,],
      choices: [retryChoices,],
      questions: [retryQuestions,],
      answer: [],
    };

    gatedFetch(gates,);
    const row = new VnPromptRow();
    row.prompts = [PROMPT,];
    const target = row.resolve("1",)!;
    const errors: string[] = [];
    const host = makeHost({ chatId: "chat-1", showError: (m,) => errors.push(m,), },);

    const first = row.answer(host, target,);
    const second = row.answer(host, target,);
    firstPost.release(undefined, true,);
    await first;
    await second;

    expect(errors,).toEqual(["VN decision failed",],);

    // Re-armed after the failure: the retry reaches the route.
    retryPost.release({ choice: { label: "Left", }, },);
    retryChoices.release({ choices: [], },);
    retryQuestions.release({ questions: [], },);
    await row.answer(host, target,);

    expect(row.prompts,).toEqual([],);
    expect(host.transcriptLines,).toEqual([],);
  });

  it("a decision that settles after dismiss adds no message", async () => {
    const post = openGate();
    const gates: Record<GateKey, Gate[]> = {
      select: [post,],
      choices: [],
      questions: [],
      answer: [],
    };

    gatedFetch(gates,);
    const row = new VnPromptRow();
    row.prompts = [PROMPT,];
    const target = row.resolve("1",)!;
    const added: ChatMessage[] = [];
    const host = makeHost({ chatId: "chat-1", addMessage: (m,) => added.push(m,), },);

    const pending = row.answer(host, target,);
    row.reset();
    post.release({ choice: { label: "Left", }, },);
    await pending;

    expect(added,).toEqual([],);
    expect(row.prompts,).toEqual([],);
  });
});

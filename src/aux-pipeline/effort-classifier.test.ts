// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { Config, } from "../config/schema";
import type { GenerationMessage, } from "../generation/gen-types-options";
import type { DecisionCallOptions, DecisionResponse, } from "./decision-client";
import {
  classifyEffort,
  EFFORT_CHOICE_ID,
  EFFORT_CLASSIFIER_TIMEOUT_MS,
  EFFORT_SCORE_ID,
  lastUserTurnText,
  resolveEffortOverride,
} from "./effort-classifier";
import { WIRE_EFFORT_LEVELS, } from "./effort-levels";

/** Build a valid decision response for the effort questions. */
function stubResponse(opts: {
  choice: string;
  score?: number;
},): DecisionResponse {
  const answers: Record<string, DecisionResponse["answers"][string]> = {
    [EFFORT_CHOICE_ID]: { type: "choice", choice: opts.choice, probabilities: { [opts.choice]: 1, }, },
  };

  if (opts.score !== undefined) {
    answers[EFFORT_SCORE_ID] = { type: "score", score: opts.score, probabilities: { "1": 1, }, };
  }

  return { model: "stub", answers, promptTokens: 1, completionTokens: 1, };
}

/** Stub transport capturing the call options it received. */
function stubTransport(response: DecisionResponse | null,): {
  calls: DecisionCallOptions[];
  call: (opts: DecisionCallOptions,) => Promise<DecisionResponse | null>;
} {
  const calls: DecisionCallOptions[] = [];
  return {
    calls,
    call: (opts,) => {
      calls.push(opts,);
      return Promise.resolve(response,);
    },
  };
}

function classifierConfig(enabled: boolean, withRoles = true,): Config {
  return {
    generation: {
      effortClassifier: { enabled, },
      modelRoles: withRoles ? { classifier: { provider: "local", model: "decision-model", }, } : {},
      providers: {
        openaiCompatible: [{ name: "local", baseUrl: "http://127.0.0.1:7180/v1", },],
      },
    },
  } as unknown as Config;
}

const MESSAGES: GenerationMessage[] = [
  { role: "system", content: "sys", },
  { role: "character", content: "  Hello traveler.  ", },
  { role: "user", content: "Check the merchant's arithmetic on the rations", },
];

describe("classifyEffort", () => {
  test("each choice maps to the right effort level", async () => {
    for (const level of ["off", "low", "medium", "high",] as const) {
      const t = stubTransport(stubResponse({ choice: level, score: 2, },),);
      const result = await classifyEffort({
        call: t.call,
        context: { lastUserMessage: "hi", baseUrl: "http://127.0.0.1:7180/v1", model: "m", },
      },);

      expect(result,).toEqual({ reasoningEffort: level, budgetBand: "medium", },);
    }
  });

  test("score maps 1..3 to small/medium/large; out-of-range yields null band", async () => {
    const bands: (string | null)[] = [];
    for (const [score, band,] of [[1, "small",], [2, "medium",], [3, "large",], [4, null,],] as const) {
      const t = stubTransport(stubResponse({ choice: "low", score, },),);
      const result = await classifyEffort({
        call: t.call,
        context: { lastUserMessage: "hi", baseUrl: "http://127.0.0.1:7180/v1", model: "m", },
      },);

      bands.push(result?.budgetBand ?? null,);
      expect(result?.budgetBand,).toBe(band,);
    }

    expect(bands,).toEqual(["small", "medium", "large", null,],);
  });

  test("missing score answer maps to null band with effort kept", async () => {
    const t = stubTransport(stubResponse({ choice: "high", },),);
    const result = await classifyEffort({
      call: t.call,
      context: { lastUserMessage: "hi", baseUrl: "http://127.0.0.1:7180/v1", model: "m", },
    },);

    expect(result,).toEqual({ reasoningEffort: "high", budgetBand: null, },);
  });

  test("transport null resolves null", async () => {
    const t = stubTransport(null,);
    const result = await classifyEffort({
      call: t.call,
      context: { lastUserMessage: "hi", baseUrl: "http://127.0.0.1:7180/v1", model: "m", },
    },);

    expect(result,).toBeNull();
  });

  test("malformed answer (unknown choice) resolves null", async () => {
    const t = stubTransport(stubResponse({ choice: "xhigh", },),);
    const result = await classifyEffort({
      call: t.call,
      context: { lastUserMessage: "hi", baseUrl: "http://127.0.0.1:7180/v1", model: "m", },
    },);

    expect(result,).toBeNull();
  });

  test("rejected transport (timeout/throw) resolves null", async () => {
    const result = await classifyEffort({
      call: () => Promise.reject(new Error("timeout",),),
      context: { lastUserMessage: "hi", baseUrl: "http://127.0.0.1:7180/v1", model: "m", },
    },);

    expect(result,).toBeNull();
  });

  test("classifier call carries the fixed short cap, both questions, and the turn state", async () => {
    const t = stubTransport(stubResponse({ choice: "low", },),);
    await classifyEffort({
      call: t.call,
      context: { lastUserMessage: "the turn", baseUrl: "http://127.0.0.1:7180/v1", model: "dm", },
    },);

    expect(t.calls.length,).toBe(1,);
    expect(t.calls[0]?.timeoutMs,).toBe(EFFORT_CLASSIFIER_TIMEOUT_MS,);
    expect(t.calls[0]?.questions.map((q,) => q.id),).toEqual([EFFORT_CHOICE_ID, EFFORT_SCORE_ID,],);
    expect(t.calls[0]?.state,).toEqual([{ role: "user", content: "the turn", },],);
    expect(t.calls[0]?.model,).toBe("dm",);
  });
});

describe("resolveEffortOverride", () => {
  test("flag off: transport never called, override null", async () => {
    const t = stubTransport(stubResponse({ choice: "high", },),);
    const result = await resolveEffortOverride({
      config: classifierConfig(false,),
      messages: MESSAGES,
      maxTokens: 400,
      call: t.call,
    },);

    expect(result,).toBeNull();
    expect(t.calls.length,).toBe(0,);
  });

  test("flag on + answered: effort and band-fraction budget override set", async () => {
    const t = stubTransport(stubResponse({ choice: "medium", score: 1, },),);
    const result = await resolveEffortOverride({
      config: classifierConfig(true,),
      messages: MESSAGES,
      maxTokens: 400,
      call: t.call,
    },);

    expect(result,).toEqual({ reasoningEffort: "medium", reasoningBudget: 100, },);
  });

  test("off maps to the wire value none", async () => {
    const t = stubTransport(stubResponse({ choice: "off", },),);
    const result = await resolveEffortOverride({
      config: classifierConfig(true,),
      messages: MESSAGES,
      maxTokens: 400,
      call: t.call,
    },);

    expect(result,).toEqual({ reasoningEffort: "none", },);
  });

  test("flag on + null classification: defaults untouched", async () => {
    const t = stubTransport(null,);
    const result = await resolveEffortOverride({
      config: classifierConfig(true,),
      messages: MESSAGES,
      maxTokens: 400,
      call: t.call,
    },);

    expect(result,).toBeNull();
    expect(t.calls.length,).toBe(1,);
  });

  test("explicit request effort wins: no classifier call", async () => {
    const t = stubTransport(stubResponse({ choice: "high", },),);
    const result = await resolveEffortOverride({
      config: classifierConfig(true,),
      messages: MESSAGES,
      maxTokens: 400,
      requestedEffort: "low",
      call: t.call,
    },);

    expect(result,).toBeNull();
    expect(t.calls.length,).toBe(0,);
  });

  test("no classifier role configured: null without a call", async () => {
    const cfg = classifierConfig(true, false,);
    const t = stubTransport(stubResponse({ choice: "high", },),);
    const result = await resolveEffortOverride({
      config: cfg,
      messages: MESSAGES,
      maxTokens: 400,
      call: t.call,
    },);

    expect(result,).toBeNull();
    expect(t.calls.length,).toBe(0,);
  });
});

describe("lastUserTurnText", () => {
  test("picks the last user/character turn, trimmed and capped", () => {
    expect(lastUserTurnText(MESSAGES,),).toBe("Check the merchant's arithmetic on the rations",);
    expect(lastUserTurnText([{ role: "system", content: "sys", },],),).toBeNull();
    const long = "x".repeat(3000,);
    expect(lastUserTurnText([{ role: "user", content: long, },],)?.length,).toBe(2000,);
  });
});

describe("WIRE_EFFORT_LEVELS", () => {
  test("exposes the llama.cpp wire vocabulary in order", () => {
    expect([...WIRE_EFFORT_LEVELS,],).toEqual(["none", "low", "medium", "high",],);
  });
});

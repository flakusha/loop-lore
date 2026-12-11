// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { beforeEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../../test-utils/isolate-only";

interface ComparisonRequestBody {
  prompt?: string;
  models?: Record<string, unknown>[];
  rating?: number;
  notes?: string;
}

const calls: { url: string; body: ComparisonRequestBody }[] = [];
let responder: (url: string,) => Response = (url,) =>
  url.startsWith("/api/v1/comparisons",)
    ? Response.json({ comparisons: [], },)
    : Response.json({ id: "", results: [], },);

// ISOLATED-only: mock.module is process-global and poisons later files
// htmx importers in a shared-process run (see test-utils/isolate-only).
if (ISOLATED) {
  mock.module("../htmx", () => ({
    apiFetch: (url: string, options?: RequestInit,) => {
      calls.push({
        url,
        body: JSON.parse(String(options?.body ?? "{}",),) as ComparisonRequestBody,
      },);

      return Promise.resolve(responder(url,),);
    },
  }),);
}

// Dynamic import: `mock.module` has to be registered before comparison.ts
// pulls in its htmx dependency, so a static import would load the real one.
const { comparisonState, } = await import("./comparison");

beforeEach(() => {
  calls.length = 0;
  responder = (url,) =>
    url.startsWith("/api/v1/comparisons",)
      ? Response.json({ comparisons: [], },)
      : Response.json({ id: "", results: [], },);

  comparisonState.comparisonPrompt = "";
  comparisonState.comparisonModels = [
    { provider: "", model: "", temperature: "", topP: "", maxTokens: "", },
    { provider: "", model: "", temperature: "", topP: "", maxTokens: "", },
  ];

  comparisonState.comparisonResults = [];
  comparisonState.comparisonHistory = [];
  comparisonState.comparisonRatings = {};
  comparisonState.loadingComparisons = false;
},);

describeOrSkip("comparisonState numeric input", () => {
  test("omits a non-numeric temperature instead of sending null", async () => {
    comparisonState.comparisonPrompt = "hello";
    comparisonState.comparisonModels = [
      { provider: "p1", model: "m1", temperature: "abc", topP: "", maxTokens: "100", },
    ];

    await comparisonState.runComparison();

    const models = calls[0]?.body.models;
    expect(models?.[0],).not.toHaveProperty("temperature",);
    expect(models?.[0]?.maxTokens,).toBe(100,);
  });

  test("add/remove model and guards skip work", async () => {
    const start = comparisonState.comparisonModels.length;
    comparisonState.addComparisonModel();
    expect(comparisonState.comparisonModels.length,).toBe(start + 1,);
    comparisonState.removeComparisonModel(start,);
    expect(comparisonState.comparisonModels.length,).toBe(start,);
    comparisonState.removeComparisonModel(0,);
    comparisonState.removeComparisonModel(0,);
    expect(comparisonState.comparisonModels.length,).toBe(1,);

    calls.length = 0;
    comparisonState.loadingComparisons = true;
    await comparisonState.runComparison();
    expect(calls.length,).toBe(0,);
    comparisonState.loadingComparisons = false;

    calls.length = 0;
    comparisonState.comparisonResults = [];
    comparisonState.comparisonRatings = {};
    await comparisonState.rateComparison(0,);
    expect(calls.length,).toBe(0,);
  });
},);

describeOrSkip("runComparison", () => {
  test("maps results onto the comparison id, resets ratings and reloads history", async () => {
    comparisonState.comparisonPrompt = "hi";
    comparisonState.comparisonModels = [
      { provider: "p1", model: "m1", temperature: "0.5", topP: "0.9", maxTokens: "42", },
    ];

    comparisonState.comparisonRatings = { overall: { rating: 3, notes: "old", }, };
    responder = (url,) =>
      url.startsWith("/api/v1/comparisons",)
        ? Response.json({
          comparisons: [{ id: "cmp-1", prompt: "hi", results: [], ratings: {}, createdAt: "now", },],
        },)
        : Response.json({
          id: "cmp-1",
          results: [{
            model: { provider: "p1", name: "m1", },
            response: "answer",
            latencyMs: 12,
            tokenCount: 4,
            cost: 0.01,
            status: "ok",
          },],
        },);

    await comparisonState.runComparison();

    expect(calls[0]?.body.prompt,).toBe("hi",);
    expect(calls[0]?.body.models?.[0],).toMatchObject({
      temperature: 0.5,
      topP: 0.9,
      maxTokens: 42,
    },);

    expect(comparisonState.comparisonResults[0]?.id,).toBe("cmp-1",);
    expect(comparisonState.comparisonResults[0]?.response,).toBe("answer",);
    expect(comparisonState.comparisonRatings,).toEqual({},);
    expect(comparisonState.comparisonHistory[0]?.id,).toBe("cmp-1",);
    expect(comparisonState.loadingComparisons,).toBe(false,);
  });

  test("leaves state alone and clears the loading flag on a failed response", async () => {
    comparisonState.comparisonModels = [{ provider: "p1", model: "m1", temperature: "", topP: "", maxTokens: "", },];
    comparisonState.comparisonResults = [];
    responder = () => new Response("boom", { status: 500, },);

    await comparisonState.runComparison();

    expect(calls.length,).toBe(1,);
    expect(comparisonState.comparisonResults,).toEqual([],);
    expect(comparisonState.loadingComparisons,).toBe(false,);
  });

  test("throws on a malformed body and still clears the loading flag", async () => {
    comparisonState.comparisonModels = [{ provider: "p1", model: "m1", temperature: "", topP: "", maxTokens: "", },];
    responder = () => new Response("not json",);

    await expect(comparisonState.runComparison(),).rejects.toThrow("Malformed JSON response",);
    expect(comparisonState.loadingComparisons,).toBe(false,);
  });
},);

describeOrSkip("loadComparisonHistory", () => {
  test("stores the history when the response is ok", async () => {
    responder = () =>
      Response.json({ comparisons: [{ id: "c1", prompt: "p", results: [], ratings: {}, createdAt: "t", },], },);

    await comparisonState.loadComparisonHistory();

    expect(calls[0]?.url,).toBe("/api/v1/comparisons?limit=20",);
    expect(comparisonState.comparisonHistory.map((c,) => c.id),).toEqual(["c1",],);
  });

  test("keeps the previous history on a failed response", async () => {
    comparisonState.comparisonHistory = [{ id: "kept", prompt: "", results: [], ratings: {}, createdAt: "", },];
    responder = () => new Response("nope", { status: 503, },);

    await comparisonState.loadComparisonHistory();

    expect(comparisonState.comparisonHistory.map((c,) => c.id),).toEqual(["kept",],);
  });

  test("throws on a malformed body", async () => {
    responder = () => new Response("not json",);

    await expect(comparisonState.loadComparisonHistory(),).rejects.toThrow("Malformed JSON response",);
  });
},);

describeOrSkip("rateComparison", () => {
  test("posts the overall rating for the selected result", async () => {
    comparisonState.comparisonResults = [{
      id: "cmp-1",
      model: { provider: "p1", name: "m1", },
      response: "",
      latencyMs: 0,
      tokenCount: 0,
      cost: 0,
      status: "ok",
    },];

    comparisonState.comparisonRatings = { overall: { rating: 4, notes: "solid", }, };

    await comparisonState.rateComparison(0,);

    expect(calls[0]?.url,).toBe("/api/v1/comparisons/cmp-1/rating",);
    expect(calls[0]?.body,).toEqual({ rating: 4, notes: "solid", },);
  });

  test("skips a result without an id", async () => {
    comparisonState.comparisonResults = [{
      model: { provider: "p1", name: "m1", },
      response: "",
      latencyMs: 0,
      tokenCount: 0,
      cost: 0,
      status: "ok",
    },];

    comparisonState.comparisonRatings = { overall: { rating: 4, notes: "", }, };

    await comparisonState.rateComparison(0,);

    expect(calls.length,).toBe(0,);
  });
},);

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, mock, test, } from "bun:test";

interface ComparisonRequestBody {
  models?: Record<string, unknown>[];
}

const calls: { url: string; body: ComparisonRequestBody }[] = [];

mock.module("../htmx", () => ({
  apiFetch: (url: string, options?: RequestInit,) => {
    calls.push({
      url,
      body: JSON.parse(String(options?.body ?? "{}",),) as ComparisonRequestBody,
    },);

    const payload = url.startsWith("/api/v1/comparisons",)
      ? { comparisons: [], }
      : { id: "cmp-1", results: [], };

    return Promise.resolve(Response.json(payload,),);
  },
}),);

describe("comparisonState numeric input", () => {
  test("omits a non-numeric temperature instead of sending null", async () => {
    // Dynamic import: `mock.module` has to be registered before comparison.ts
    // pulls in its htmx dependency, so a static import would load the real one.
    const { comparisonState, } = await import("./comparison");
    calls.length = 0;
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
    // Dynamic import: mock.module must be registered before comparison.ts loads its htmx dependency.
    const { comparisonState, } = await import("./comparison");

    const start = comparisonState.comparisonModels.length;
    comparisonState.addComparisonModel();
    expect(comparisonState.comparisonModels.length,).toBe(start + 1,);
    comparisonState.removeComparisonModel(start,);
    expect(comparisonState.comparisonModels.length,).toBe(start,);
    comparisonState.removeComparisonModel(0,);
    comparisonState.removeComparisonModel(0,);
    expect(comparisonState.comparisonModels.length >= 1,).toBe(true,);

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
});

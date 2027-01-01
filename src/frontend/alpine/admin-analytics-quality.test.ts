// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Pure projection helpers for the admin analytics quality widgets. */
import { describe, expect, test, } from "bun:test";
import {
  projectFinishReasons,
  projectQualityModels,
  projectQualityTrend,
} from "./admin-analytics-quality";

describe("projectQualityTrend", () => {
  test("scales bars against the series max", () => {
    const rows = projectQualityTrend([
      {
        date: "2026-01-01",
        generations: 2,
        totalTokens: 100,
        avgLatencyMs: 500,
        avgTokensPerSecond: 25,
        avgRepetitionRate: 0.5,
      },
      {
        date: "2026-01-02",
        generations: 1,
        totalTokens: 50,
        avgLatencyMs: 250,
        avgTokensPerSecond: 50,
        avgRepetitionRate: 0.25,
      },
    ],);

    expect(rows,).toHaveLength(2,);
    expect(rows[0]?.latencyPct,).toBe(100,);
    expect(rows[0]?.tokensPerSecondPct,).toBe(50,);
    expect(rows[0]?.repetitionPct,).toBe(100,);
    expect(rows[1]?.latencyPct,).toBe(50,);
    expect(rows[1]?.tokensPerSecondPct,).toBe(100,);
  });

  test("undefined input projects to an empty series", () => {
    expect(projectQualityTrend(undefined,),).toEqual([],);
  });
});

describe("projectQualityModels", () => {
  test("scales latency and throughput against the series max", () => {
    const rows = projectQualityModels([
      {
        model: "a",
        provider: "p",
        generations: 3,
        promptTokens: 300,
        completionTokens: 120,
        totalTokens: 420,
        avgLatencyMs: 400,
        avgTokensPerSecond: 20,
        avgRepetitionRate: 0.1,
      },
      {
        model: "b",
        provider: "p",
        generations: 1,
        promptTokens: 100,
        completionTokens: 40,
        totalTokens: 140,
        avgLatencyMs: 200,
        avgTokensPerSecond: 10,
        avgRepetitionRate: 0.2,
      },
    ],);

    expect(rows[0]?.latencyPct,).toBe(100,);
    expect(rows[1]?.latencyPct,).toBe(50,);
    expect(rows[1]?.tokensPerSecondPct,).toBe(50,);
  });

  test("undefined input projects to an empty series", () => {
    expect(projectQualityModels(undefined,),).toEqual([],);
  });
});

describe("projectFinishReasons", () => {
  test("solves counts into percentages of the max", () => {
    const rows = projectFinishReasons([
      { reason: "stop", count: 8, },
      { reason: "length", count: 4, },
    ],);

    expect(rows[0]?.pct,).toBe(100,);
    expect(rows[1]?.pct,).toBe(50,);
  });

  test("undefined input projects to an empty series", () => {
    expect(projectFinishReasons(undefined,),).toEqual([],);
  });
});

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { asNum, headerGet, parseDeepLUsage, parseOpenRouter, parseResetAt, } from "./usage-parsers";

const NOW = 1_700_000_000_000;

describe("asNum", () => {
  test("accepts finite numbers and numeric strings", () => {
    expect(asNum(3.5,),).toBe(3.5,);
    expect(asNum(" 42 ",),).toBe(42,);
    expect(asNum(0,),).toBe(0,);
  });

  test("rejects blank, non-numeric, non-finite, and non-number values", () => {
    expect(asNum("",),).toBeUndefined();
    expect(asNum("   ",),).toBeUndefined();
    expect(asNum("abc",),).toBeUndefined();
    expect(asNum(Number.NaN,),).toBeUndefined();
    expect(asNum(Number.POSITIVE_INFINITY,),).toBeUndefined();
    expect(asNum(true,),).toBeUndefined();
    expect(asNum(null,),).toBeUndefined();
    expect(asNum(undefined,),).toBeUndefined();
  });
});

describe("parseOpenRouter", () => {
  test("reads usage/limit from the data envelope and budget reset", () => {
    const snap = parseOpenRouter("openrouter", {
      data: {
        usage: 12.5,
        limit: 100,
        limit_remaining: 87.5,
        effective_budget: { resets_at: "2024-01-01T00:00:00Z", },
      },
    }, NOW,);

    expect(snap.source,).toBe("openrouter-key",);
    expect(snap.spendUsd,).toBe(12.5,);
    expect(snap.limitUsd,).toBe(100,);
    expect(snap.remainingUsd,).toBe(87.5,);
    expect(snap.resetAt,).toBe("2024-01-01T00:00:00Z",);
    expect(snap.fetchedAt,).toBe(NOW,);
  });

  test("falls back to effective_budget fields and accepts numeric strings", () => {
    const snap = parseOpenRouter("openrouter", {
      effective_budget: { spend_usd: "3", limit_usd: 50, remaining_usd: "47", },
    }, NOW,);

    expect(snap.spendUsd,).toBe(3,);
    expect(snap.limitUsd,).toBe(50,);
    expect(snap.remainingUsd,).toBe(47,);
    expect(snap.resetAt,).toBeUndefined();
  });

  test("non-object body yields an empty snapshot", () => {
    const snap = parseOpenRouter("openrouter", "nope", NOW,);
    expect(snap.spendUsd,).toBeUndefined();
    expect(snap.provider,).toBe("openrouter",);
  });
});

describe("parseDeepLUsage", () => {
  test("computes remaining characters and clamps at zero", () => {
    const snap = parseDeepLUsage("deepl", { character_count: 250, character_limit: 1000, }, NOW,);
    expect(snap.tokensUsed,).toBe(250,);
    expect(snap.tokensRemaining,).toBe(750,);

    const over = parseDeepLUsage("deepl", { character_count: 1500, character_limit: 1000, }, NOW,);
    expect(over.tokensRemaining,).toBe(0,);
  });

  test("treats the 1e12 sentinel as unlimited (no remaining)", () => {
    const snap = parseDeepLUsage("deepl", { character_count: 10, character_limit: 1e12, }, NOW,);
    expect(snap.tokensRemaining,).toBeUndefined();
  });

  test("missing fields stay undefined", () => {
    const snap = parseDeepLUsage("deepl", {}, NOW,);
    expect(snap.tokensUsed,).toBeUndefined();
    expect(snap.tokensRemaining,).toBeUndefined();
  });
});

describe("headerGet", () => {
  test("reads through a Headers-like get()", () => {
    expect(headerGet(new Headers({ "x-quota": "9", },), "x-quota",),).toBe("9",);
    expect(headerGet({ get: () => null, }, "x-quota",),).toBeUndefined();
  });

  test("matches record keys case-insensitively", () => {
    expect(headerGet({ "X-Quota": "7", }, "x-quota",),).toBe("7",);
    expect(headerGet({ other: "1", }, "x-quota",),).toBeUndefined();
  });
});

describe("parseResetAt", () => {
  test("undefined stays undefined", () => {
    expect(parseResetAt(undefined, NOW,),).toBeUndefined();
  });

  test("epoch-seconds string becomes an ISO instant from now", () => {
    expect(parseResetAt("3600", NOW,),).toBe(new Date(NOW + 3_600_000,).toISOString(),);
  });

  test("non-empty expiry strings pass through; garbage does not", () => {
    const expiry = parseResetAt("Thu, 01 Jan 1970 01:00:00 GMT", NOW,);
    expect(expiry,).toBe("Thu, 01 Jan 1970 01:00:00 GMT",);
    expect(parseResetAt("not-a-date", NOW,),).toBeUndefined();
  });
});

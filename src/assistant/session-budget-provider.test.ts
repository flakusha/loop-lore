// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { type ProviderLimitCall, providerLimitFailure, type ProviderLimitLedger, } from "./session-budget-provider";

type Verdict =
  | { allowed: true }
  | { allowed: false; reason: "rpm" | "tokensPerDay" | "quota"; retryAtMs: number | null };

function makeLedger(verdict: Verdict,) {
  const calls: { profile: string; limits: ProviderLimitCall["limits"] }[] = [];
  const ledger: ProviderLimitLedger = {
    check(profile, limits,) {
      calls.push({ profile, limits, },);
      return verdict;
    },
  };

  return { ledger, calls, };
}

describe("providerLimitFailure", () => {
  it("returns null when the ledger allows the call and passes profile + limits through", () => {
    const limits = { rpm: 5, tokensPerDay: 1_000, };
    const { ledger, calls, } = makeLedger({ allowed: true, },);

    expect(providerLimitFailure(ledger, { profile: "main", limits, },),).toBeNull();
    expect(calls,).toEqual([{ profile: "main", limits, },],);
    expect(calls[0]!.limits,).toBe(limits,);
  });

  it("formats an rpm failure with the retry instant", () => {
    const retryAtMs = Date.UTC(2026, 0, 2, 3, 4, 5,);
    const { ledger, } = makeLedger({ allowed: false, reason: "rpm", retryAtMs, },);

    expect(providerLimitFailure(ledger, { profile: "claude", limits: { rpm: 3, }, },),).toBe(
      "claude is over its provider limit (rpm; retry at 2026-01-02T03:04:05.000Z)",
    );
  });

  it("omits the retry suffix when the ledger has no retry instant", () => {
    const { ledger, calls, } = makeLedger({ allowed: false, reason: "tokensPerDay", retryAtMs: null, },);

    expect(providerLimitFailure(ledger, { profile: "deepseek", },),).toBe(
      "deepseek is over its provider limit (tokensPerDay)",
    );

    expect(calls[0]!.limits,).toBeUndefined();
  });

  it("formats a quota failure with its retry instant", () => {
    const retryAtMs = Date.UTC(2025, 11, 31, 23, 59, 59,);
    const { ledger, } = makeLedger({ allowed: false, reason: "quota", retryAtMs, },);

    expect(providerLimitFailure(ledger, { profile: "goose", limits: {}, },),).toBe(
      "goose is over its provider limit (quota; retry at 2025-12-31T23:59:59.000Z)",
    );
  });
});

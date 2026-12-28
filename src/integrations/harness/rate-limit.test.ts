// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";

import { HarnessAcpError, } from "./adapter-types";
import { HarnessDispatchError, } from "./dispatch";
import { classifyHarnessRateLimit, hasProvenSideEffects, } from "./rate-limit";

describe("classifyHarnessRateLimit", () => {
  it("classifies HTTP 429 as retryable rate limit", () => {
    const error = Object.assign(new Error("too many requests",), { statusCode: 429, retryAfter: 2, },);
    const out = classifyHarnessRateLimit(error,);
    expect(out.retryable,).toBe(true,);
    if (out.retryable) {
      expect(out.reason,).toBe("rate_limited",);
      expect(typeof out.resetAt,).toBe("string",);
    }
  });

  it("classifies quota/rpm/token-cap reasons", () => {
    expect(classifyHarnessRateLimit(Object.assign(new Error("quota",), { reason: "quota", },),),).toMatchObject({
      retryable: true,
      reason: "quota_exhausted",
    },);

    expect(classifyHarnessRateLimit(Object.assign(new Error("rpm",), { reason: "rpm", },),),).toMatchObject({
      retryable: true,
      reason: "rpm_exceeded",
    },);

    expect(classifyHarnessRateLimit(Object.assign(new Error("tokensPerDay",), { reason: "tokensPerDay", },),),)
      .toMatchObject({
        retryable: true,
        reason: "token_cap_exceeded",
      },);
  });

  it("reads resetAt metadata", () => {
    const resetAt = "2030-01-01T00:00:00.000Z";
    const out = classifyHarnessRateLimit(Object.assign(new Error("rate limited",), { statusCode: 429, resetAt, },),);
    expect(out,).toEqual({ retryable: true, reason: "rate_limited", resetAt, },);
  });

  it("detects rate-limit text conservatively", () => {
    expect(classifyHarnessRateLimit(new Error("Provider rate limit reached",),),).toMatchObject({
      retryable: true,
      reason: "rate_limited",
      resetAt: null,
    },);
  });

  it("does not retry non-rate-limit dispatch failures", () => {
    expect(classifyHarnessRateLimit(new HarnessDispatchError("role_denied", "denied",),).retryable,).toBe(false,);
    expect(classifyHarnessRateLimit(new HarnessDispatchError("prompt_injection_blocked", "blocked",),).retryable,).toBe(
      false,
    );
    expect(classifyHarnessRateLimit(new HarnessDispatchError("budget_exceeded", "budget",),).retryable,).toBe(false,);
    expect(classifyHarnessRateLimit(new HarnessDispatchError("harness_disabled", "off",),).retryable,).toBe(false,);
  });

  it("does not retry proven-side-effect failures", () => {
    const error = new HarnessAcpError("provider", "429", { sideEffects: { toolCalls: 1, toolResults: 0, }, },);
    expect(hasProvenSideEffects(error,),).toBe(true,);
    expect(classifyHarnessRateLimit(error,),).toEqual({ retryable: false, reason: "proven_side_effects", },);
  });

  it("treats unknown/non-rate-limit failures as non-retryable", () => {
    expect(classifyHarnessRateLimit(new Error("socket hang up",),).retryable,).toBe(false,);
    expect(classifyHarnessRateLimit(new HarnessDispatchError("turn_failed", "plain failure",),).retryable,).toBe(
      false,
    );
  });
});

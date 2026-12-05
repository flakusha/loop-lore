// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { classifyLimitHit, emitLimitHit, type LimitHitEvent, limitHitResetAt, } from "./limit-hit-event";

/** Deterministic fake failure metadata — no network or vendor calls. */
function fakeError(fields: {
  message?: string;
  statusCode?: number;
  reason?: string;
  code?: string;
  retryAfter?: number;
  resetAt?: string;
},): Error {
  return Object.assign(new Error(fields.message ?? "fake failure",), fields,);
}

function sample(reason: LimitHitEvent["reason"],): LimitHitEvent {
  return {
    reason,
    provider: "test-provider",
    model: "test-model",
    task: "generate-route",
    turnId: "turn-1",
    resetAt: "2030-01-01T00:00:00.000Z",
  };
}

describe("limit-hit event", () => {
  for (
    const [reason, error,] of [
      ["429", fakeError({ statusCode: 429, },),],
      ["quota", fakeError({ reason: "quota", },),],
      ["rpm", fakeError({ code: "rpm", },),],
      ["token-cap", fakeError({ reason: "tokensPerDay", },),],
    ] as const
  ) {
    test(`classifies ${reason}`, () => {
      expect(classifyLimitHit(error,),).toBe(reason,);
    });
  }

  test("default-off emits nothing and sinks remain per-call", () => {
    const first: LimitHitEvent[] = [];
    const second: LimitHitEvent[] = [];
    emitLimitHit(undefined, sample("429",),);
    emitLimitHit((event,) => {
      first.push(event,);
    }, sample("429",),);

    emitLimitHit(undefined, sample("quota",),);
    emitLimitHit((event,) => {
      second.push(event,);
    }, sample("rpm",),);

    expect(first,).toEqual([sample("429",),],);
    expect(second,).toEqual([sample("rpm",),],);
  });

  test("429 emits typed fields including reset when present", () => {
    const event = sample("429",);
    const emitted: LimitHitEvent[] = [];
    emitLimitHit((e,) => {
      emitted.push(e,);
    }, event,);

    expect(emitted,).toEqual([event,],);
    expect(classifyLimitHit(fakeError({ statusCode: 429, retryAfter: 7, },),),).toBe("429",);
    const reset = limitHitResetAt(fakeError({ statusCode: 429, retryAfter: 7, },),);
    expect(reset,).toBeDefined();
    expect(Date.parse(reset ?? "",),).toBeGreaterThanOrEqual(Date.now() + 6000,);
    expect(limitHitResetAt(new Error("generic",),),).toBeUndefined();
  });

  test("redaction guard blocks a secret witness and prompt text", () => {
    const secret = "sk-secret1234567890";
    const event: LimitHitEvent = {
      ...sample("quota",),
      provider: "test-provider",
      model: `model apiKey=${secret}`,
      task: `summarise this prompt:\nAuthorization: Bearer ${secret}`,
      turnId: '{"messages":[{"role":"user","content":"secret prompt"}]}',
    };

    const emitted: LimitHitEvent[] = [];
    emitLimitHit((e,) => {
      emitted.push(e,);
    }, event,);

    expect(emitted,).toHaveLength(1,);
    expect(emitted[0]?.model,).toBe("[redacted]",);
    expect(emitted[0]?.task,).toBe("[redacted]",);
    expect(emitted[0]?.turnId,).toBe("[redacted]",);
    expect(emitted[0]?.provider,).toBe("test-provider",);
    expect(JSON.stringify(emitted,),).not.toContain(secret,);
    expect(JSON.stringify(emitted,),).not.toContain("secret prompt",);
  });
});

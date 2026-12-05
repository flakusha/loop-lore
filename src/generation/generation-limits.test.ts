// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Generation rate limiting + concurrency limits
 * (TASK-generation-rate-limiting-and-concurrency-limits).
 *
 * Covers the unified `generation.limits` surface: tiered semaphore
 * (per-user / per-chat / global) over the cancellation-tracker registry,
 * the opt-in `createRateLimiter` request-rate gate (per-user key, per-IP
 * fallback, 429 + headers), the reject-fast default vs queue-hold mode,
 * and the config defaults + env-map entries.
 *
 * Parallel-safe: every test seeds uniquely-owned ids
 * (`pid`-suffixed), clears the tracker maps in `afterEach`, and builds a
 * fresh `createRateLimiter` per test (destroyed after) — no shared buckets.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { randomUUID, } from "node:crypto";
import { envMap, } from "../config/schema-class/env-map";
import {
  GENERATION_LIMITS_DEFAULTS,
  GENERATION_QUEUE_HOLD_DEFAULTS,
  GENERATION_REQUEST_RATE_DEFAULTS,
} from "../config/sections/generation/defaults";
import { createRateLimiter, } from "../middleware/rate-limit";
import { activeGenerations, chatToAttempt, } from "./cancellation-tracker/state";
import {
  acquireConcurrency,
  concurrencyRejection,
  destroyGenerationRequestLimiters,
  gateConcurrency,
  gateRequestRate,
  getGenerationRequestLimiter,
  holdForScope,
  LIMITS_DEFAULTS,
  rateLimitRejection,
  resolveLimitsPolicy,
} from "./flow-control";

/** Unique owner id per test — never collides with sibling files. */
function freshUser(): string {
  return `limits-user-${process.pid}-${randomUUID()}`;
}

/** Unique chat id per test — never collides with sibling files. */
function freshChat(): string {
  return `limits-chat-${process.pid}-${randomUUID()}`;
}

/** Seed one tracked generation owned by `actorId` in `chatId`. */
function seedActive(chatId: string, actorId: string,): string {
  const attemptId = `limits-att-${process.pid}-${randomUUID()}`;
  activeGenerations.set(attemptId, { chatId, attemptId, actorId, } as never,);
  chatToAttempt.set(chatId, attemptId,);
  return attemptId;
}

afterEach(() => {
  activeGenerations.clear();
  chatToAttempt.clear();
  destroyGenerationRequestLimiters();
},);

describe("resolveLimitsPolicy", () => {
  test("missing config reads documented defaults", () => {
    expect(resolveLimitsPolicy(undefined,),).toEqual(LIMITS_DEFAULTS,);
    expect(resolveLimitsPolicy(undefined,),).toEqual(GENERATION_LIMITS_DEFAULTS,);
  });

  test("runtime defaults match config defaults", () => {
    expect(LIMITS_DEFAULTS,).toEqual(GENERATION_LIMITS_DEFAULTS,);
  });

  test("generation.limits wins per-field", () => {
    const policy = resolveLimitsPolicy({
      generation: { limits: { maxConcurrentPerUser: 3, queueTimeoutMs: 100, }, },
    } as never,);

    expect(policy.maxConcurrentPerUser,).toBe(3,);
    expect(policy.queueTimeoutMs,).toBe(100,);
    expect(policy.maxConcurrentGlobal,).toBe(0,);
  });

  test("unset limits caps fall back to legacy flowControl", () => {
    const policy = resolveLimitsPolicy({
      generation: { flowControl: { maxConcurrentGlobal: 5, maxConcurrentPerChat: 2, }, },
    } as never,);

    expect(policy.maxConcurrentGlobal,).toBe(5,);
    expect(policy.maxConcurrentPerChat,).toBe(2,);
    expect(policy.maxConcurrentPerUser,).toBe(0,);
  });

  test("request rate is disabled by default", () => {
    expect(resolveLimitsPolicy(undefined,).requestRate.maxRequests,).toBe(0,);
  });

  test("request-rate and queue-hold slices match their documented constants", () => {
    const policy = resolveLimitsPolicy(undefined,);
    expect(policy.requestRate,).toEqual(GENERATION_REQUEST_RATE_DEFAULTS,);
    expect(policy.queueHold,).toEqual(GENERATION_QUEUE_HOLD_DEFAULTS,);
  });
});

describe("gateConcurrency per-user tier", () => {
  test("a full user house refuses that user but not others", () => {
    const user = freshUser();
    const chat = freshChat();
    seedActive(chat, user,);
    const policy = { ...LIMITS_DEFAULTS, maxConcurrentPerUser: 1, };
    expect(gateConcurrency(chat, policy, user,),).toBe("user",);
    expect(gateConcurrency(chat, policy, freshUser(),),).toBeNull();
  });

  test("per-user tier is skipped without a caller identity", () => {
    const chat = freshChat();
    seedActive(chat, freshUser(),);
    const policy = { ...LIMITS_DEFAULTS, maxConcurrentPerUser: 1, };
    expect(gateConcurrency(chat, policy,),).toBeNull();
  });

  test("system entries never count toward any caller", () => {
    const chat = freshChat();
    seedActive(chat, "system-autogen",);
    const policy = { ...LIMITS_DEFAULTS, maxConcurrentPerUser: 1, };
    expect(gateConcurrency(chat, policy, freshUser(),),).toBeNull();
  });

  test("global tier still wins over the user tier", () => {
    const user = freshUser();
    seedActive(freshChat(), user,);
    const policy = { ...LIMITS_DEFAULTS, maxConcurrentGlobal: 1, maxConcurrentPerUser: 10, };
    expect(gateConcurrency(freshChat(), policy, user,),).toBe("global",);
  });
});

describe("gateRequestRate", () => {
  test("disabled when maxRequests is not positive", () => {
    expect(
      gateRequestRate({ userId: freshUser(), windowMs: 60_000, maxRequests: 0, },),
    ).toBeNull();
  });

  test("null when neither user nor IP is known", () => {
    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 1, },);
    try {
      expect(
        gateRequestRate({ windowMs: 60_000, maxRequests: 1, limiter, },),
      ).toBeNull();
    } finally {
      limiter.destroy();
    }
  });

  test("per-user key blocks over budget with a user scope", () => {
    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2, },);
    try {
      const user = freshUser();
      const opts = { userId: user, windowMs: 60_000, maxRequests: 2, limiter, };
      expect(gateRequestRate(opts,)?.allowed,).toBe(true,);
      expect(gateRequestRate(opts,)?.allowed,).toBe(true,);
      const blocked = gateRequestRate(opts,);
      expect(blocked?.allowed,).toBe(false,);
      expect(blocked?.scope,).toBe("user",);
      expect(blocked?.result.limit,).toBe(2,);
      expect(blocked?.result.resetSec,).toBeGreaterThan(0,);
    } finally {
      limiter.destroy();
    }
  });

  test("per-IP fallback keys on the client address", () => {
    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 1, },);
    try {
      const first = gateRequestRate({
        clientIp: "203.0.113.7",
        windowMs: 60_000,
        maxRequests: 1,
        limiter,
      },);

      expect(first?.allowed,).toBe(true,);
      expect(first?.scope,).toBe("ip",);
      const second = gateRequestRate({
        clientIp: "203.0.113.7",
        windowMs: 60_000,
        maxRequests: 1,
        limiter,
      },);

      expect(second?.allowed,).toBe(false,);
      // A different address keeps its own bucket.
      const other = gateRequestRate({
        clientIp: "203.0.113.8",
        windowMs: 60_000,
        maxRequests: 1,
        limiter,
      },);

      expect(other?.allowed,).toBe(true,);
    } finally {
      limiter.destroy();
    }
  });

  test("user identity wins over the client IP", () => {
    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 1, },);
    try {
      const user = freshUser();
      const opts = {
        userId: user,
        clientIp: "203.0.113.9",
        windowMs: 60_000,
        maxRequests: 1,
        limiter,
      };

      expect(gateRequestRate(opts,)?.scope,).toBe("user",);
      expect(gateRequestRate(opts,)?.allowed,).toBe(false,);
      // The IP bucket is untouched — the user key took the charge.
      const ipOnly = gateRequestRate({
        clientIp: "203.0.113.9",
        windowMs: 60_000,
        maxRequests: 1,
        limiter,
      },);

      expect(ipOnly?.allowed,).toBe(true,);
    } finally {
      limiter.destroy();
    }
  });
});

describe("acquireConcurrency", () => {
  test("reject-fast default returns the contended scope at once", async () => {
    const chat = freshChat();
    seedActive(chat, freshUser(),);
    const policy = { ...LIMITS_DEFAULTS, maxConcurrentGlobal: 1, };
    // "At once" is the hold decision, not a wall-clock duration: with the
    // queue-hold OFF, acquireConcurrency returns after ONE gate check — no
    // polling timers are ever scheduled, whatever the machine load.
    expect(holdForScope("global", policy,),).toBe(false,);
    expect(await acquireConcurrency({ chatId: chat, policy, },),).toBe("global",);
  });

  test("queue-hold admits when a slot frees in time", async () => {
    const chat = freshChat();
    seedActive(chat, freshUser(),);
    const policy = {
      ...LIMITS_DEFAULTS,
      maxConcurrentGlobal: 1,
      queueHold: { global: true, perChat: false, perUser: false, },
      queueTimeoutMs: 2_000,
    };

    setTimeout(() => {
      activeGenerations.clear();
      chatToAttempt.clear();
    }, 30,);

    expect(await acquireConcurrency({ chatId: chat, policy, },),).toBeNull();
  });

  test("queue-hold refuses after the timeout when no slot frees", async () => {
    const chat = freshChat();
    seedActive(chat, freshUser(),);
    const policy = {
      ...LIMITS_DEFAULTS,
      maxConcurrentGlobal: 1,
      queueHold: { global: true, perChat: false, perUser: false, },
      queueTimeoutMs: 60,
    };

    expect(await acquireConcurrency({ chatId: chat, policy, },),).toBe("global",);
  });

  test("holdForScope follows the per-scope policy", () => {
    const policy = {
      ...LIMITS_DEFAULTS,
      queueHold: { global: false, perChat: true, perUser: false, },
    };

    expect(holdForScope("chat", policy,),).toBe(true,);
    expect(holdForScope("global", policy,),).toBe(false,);
    expect(holdForScope("user", policy,),).toBe(false,);
  });
});

describe("structured rejections", () => {
  test("concurrencyRejection is a 409 with scope + limit", async () => {
    const res = concurrencyRejection("user", 2,);
    expect(res.status,).toBe(409,);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code,).toBe("CONFLICT",);
    expect(body.data,).toEqual({ scope: "user", limit: 2, },);
  });

  test("rateLimitRejection is a 429 with headers and structured data", async () => {
    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 1, },);
    try {
      const user = freshUser();
      expect(
        gateRequestRate({ userId: user, windowMs: 60_000, maxRequests: 1, limiter, },)?.allowed,
      ).toBe(true,);

      const blocked = gateRequestRate({ userId: user, windowMs: 60_000, maxRequests: 1, limiter, },);
      expect(blocked?.allowed,).toBe(false,);
      const res = rateLimitRejection(blocked!,);
      expect(res.status,).toBe(429,);
      expect(res.headers.get("X-RateLimit-Limit",),).toBe("1",);
      expect(res.headers.get("X-RateLimit-Remaining",),).toBe("0",);
      expect(res.headers.get("X-RateLimit-Reset",),).not.toBeNull();
      expect(res.headers.get("Retry-After",),).not.toBeNull();
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.code,).toBe("TOO_MANY_REQUESTS",);
      expect(body.data,).toEqual({ scope: "user", limit: 1, retryAfterSec: blocked!.result.resetSec, },);
    } finally {
      limiter.destroy();
    }
  });
});

describe("config defaults", () => {
  test("documented generation.limits defaults", () => {
    expect(GENERATION_LIMITS_DEFAULTS,).toEqual({
      maxConcurrentGlobal: 0,
      maxConcurrentPerChat: 0,
      maxConcurrentPerUser: 0,
      requestRate: { windowMs: 60_000, maxRequests: 0, },
      queueHold: { global: false, perChat: false, perUser: false, },
      queueTimeoutMs: 5_000,
    },);
  });

  test("env-map carries the generation.limits entries", () => {
    const map = envMap();
    expect(map.GENERATION_LIMITS_MAX_CONCURRENT_GLOBAL,).toBe("generation.limits.maxConcurrentGlobal",);
    expect(map.GENERATION_LIMITS_MAX_CONCURRENT_PER_CHAT,).toBe("generation.limits.maxConcurrentPerChat",);
    expect(map.GENERATION_LIMITS_MAX_CONCURRENT_PER_USER,).toBe("generation.limits.maxConcurrentPerUser",);
    expect(map.GENERATION_LIMITS_REQUEST_WINDOW_MS,).toBe("generation.limits.requestRate.windowMs",);
    expect(map.GENERATION_LIMITS_REQUEST_MAX,).toBe("generation.limits.requestRate.maxRequests",);
    expect(map.GENERATION_LIMITS_QUEUE_TIMEOUT_MS,).toBe("generation.limits.queueTimeoutMs",);
    expect(map.GENERATION_LIMITS_HOLD_GLOBAL,).toBe("generation.limits.queueHold.global",);
    expect(map.GENERATION_LIMITS_HOLD_PER_CHAT,).toBe("generation.limits.queueHold.perChat",);
    expect(map.GENERATION_LIMITS_HOLD_PER_USER,).toBe("generation.limits.queueHold.perUser",);
  });
});

describe("getGenerationRequestLimiter", () => {
  test("same signature returns the identical instance", () => {
    const first = getGenerationRequestLimiter(60_000, 2,);
    const second = getGenerationRequestLimiter(60_000, 2,);

    expect(second,).toBe(first,);
  });

  test("different signature returns a different instance", () => {
    const base = getGenerationRequestLimiter(60_000, 2,);
    const other = getGenerationRequestLimiter(30_000, 2,);

    expect(other,).not.toBe(base,);
  });

  test("destroy then re-get yields a fresh instance", () => {
    const before = getGenerationRequestLimiter(60_000, 2,);
    destroyGenerationRequestLimiters();
    const after = getGenerationRequestLimiter(60_000, 2,);

    expect(after,).not.toBe(before,);
  });
});

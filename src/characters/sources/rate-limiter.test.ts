// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/characters/sources/rate-limiter.test.ts
//
// Unit tests for ProviderRateLimiter, driven by a fake clock: sleep()
// records the delay and advances time instead of waiting in real time.

import { describe, expect, it, } from "bun:test";
import {
  ProviderRateLimiter,
  SourceBlockedError,
  SourceRateLimitedError,
} from "./rate-limiter";

function fakeClock() {
  let t = 0;
  const sleeps: number[] = [];
  const options = {
    now: () => t,
    sleep: async (ms: number,) => {
      sleeps.push(ms,);
      t += ms;
    },
    random: () => 0.5, // interval = 1500 + 0.5 * 800 = 1900ms
  };

  return {
    sleeps,
    sleep: options.sleep,
    options,
    time: () => t,
    advance: (ms: number,) => {
      t += ms;
    },
  };
}

function httpError(status: number, retryAfterMs?: number,) {
  return Object.assign(new Error(`http ${status}`,), {
    status,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs, }),
  },);
}

describe("ProviderRateLimiter serialization", () => {
  it("runs concurrently submitted calls one at a time, in submission order, honoring the min interval", async () => {
    const clock = fakeClock();
    const limiter = new ProviderRateLimiter(clock.options,);
    let active = 0;
    let maxActive = 0;
    const order: number[] = [];
    const starts: number[] = [];
    const make = (n: number,) => async () => {
      active++;
      maxActive = Math.max(maxActive, active,);
      order.push(n,);
      starts.push(clock.time(),);
      await clock.sleep(10,);
      active--;
      return n;
    };

    const results = await Promise.all([
      limiter.execute(make(1,),),
      limiter.execute(make(2,),),
      limiter.execute(make(3,),),
    ],);

    expect(results,).toEqual([1, 2, 3,],);
    expect(order,).toEqual([1, 2, 3,],);
    expect(maxActive,).toBe(1,);
    // Minimum 1500ms between upstream call starts (fn's own 10ms sleep included).
    expect(Number(starts[1],) - Number(starts[0],),).toBeGreaterThanOrEqual(1500,);
    expect(Number(starts[2],) - Number(starts[1],),).toBeGreaterThanOrEqual(1500,);
  });

  it("delays the third call once the burst bucket (2) is exhausted", async () => {
    const clock = fakeClock();
    const limiter = new ProviderRateLimiter(clock.options,);
    const starts: number[] = [];
    const record = async () => {
      starts.push(clock.time(),);
      return "ok";
    };

    await limiter.execute(record,);
    await limiter.execute(record,);
    // Two tokens spent; next token refills after 10s. At t=1900 (2nd call)
    // 1.19 tokens had accrued and 1 was spent, leaving ~0.19 -> ~8100ms to wait (float ceil: 8101).
    expect(limiter.health(),).toBe("rate_limited",);
    expect(limiter.retryAfterMs(),).toBe(8101,);

    await limiter.execute(record,);

    expect(starts,).toEqual([0, 1900, 10001,],);
    expect(clock.sleeps,).toContain(8101,);
    expect(limiter.health(),).toBe("rate_limited",);
  });
});

describe("ProviderRateLimiter retry and circuit-break", () => {
  it("retries a 429 once and then succeeds", async () => {
    const clock = fakeClock();
    const limiter = new ProviderRateLimiter(clock.options,);
    const starts: number[] = [];
    let attempts = 0;

    const result = await limiter.execute(async () => {
      attempts++;
      starts.push(clock.time(),);
      if (attempts === 1) { throw httpError(429,); }
      return "ok";
    },);

    expect(result,).toBe("ok",);
    expect(attempts,).toBe(2,);
    expect(clock.sleeps,).toContain(2000,);
    expect(starts,).toEqual([0, 2000,],);
  });

  it("retries a 503 once and then succeeds", async () => {
    const clock = fakeClock();
    const limiter = new ProviderRateLimiter(clock.options,);
    let attempts = 0;

    const result = await limiter.execute(async () => {
      attempts++;
      if (attempts === 1) { throw httpError(503,); }
      return "ok";
    },);

    expect(result,).toBe("ok",);
    expect(attempts,).toBe(2,);
  });

  it("throws SourceRateLimitedError after 429s exhaust retries and opens the circuit", async () => {
    const clock = fakeClock();
    const limiter = new ProviderRateLimiter(clock.options,);
    const starts: number[] = [];
    let attempts = 0;
    const alwaysLimited = async (): Promise<string> => {
      attempts++;
      starts.push(clock.time(),);
      throw httpError(429,);
    };

    let caught: unknown;
    try {
      await limiter.execute(alwaysLimited,);
    } catch (error) {
      caught = error;
    }

    expect(caught,).toBeInstanceOf(SourceRateLimitedError,);
    expect(caught,).toMatchObject({ name: "SourceRateLimitedError", retryAfterMs: 300_000, },);
    expect(attempts,).toBe(3,);
    expect(clock.sleeps,).toContain(2000,);
    expect(clock.sleeps,).toContain(4000,);
    expect(limiter.health(),).toBe("rate_limited",);
    expect(limiter.retryAfterMs(),).toBe(300_000,);

    // While the circuit is open, execute fails fast without calling upstream.
    const sleepsBefore = clock.sleeps.length;
    await expect(limiter.execute(alwaysLimited,),).rejects.toThrow(SourceRateLimitedError,);
    expect(attempts,).toBe(3,);
    expect(clock.sleeps.length,).toBe(sleepsBefore,);
    expect(starts.length,).toBe(3,);
  });

  it("honours retryAfterMs from the provider error", async () => {
    const clock = fakeClock();
    const limiter = new ProviderRateLimiter(clock.options,);
    const starts: number[] = [];
    let attempts = 0;

    const result = await limiter.execute(async () => {
      attempts++;
      starts.push(clock.time(),);
      if (attempts === 1) { throw httpError(429, 5000,); }
      return "ok";
    },);

    expect(result,).toBe("ok",);
    expect(attempts,).toBe(2,);
    expect(clock.sleeps[0],).toBe(5000,);
    expect(starts,).toEqual([0, 5000,],);
  });

  it("caps retryAfterMs backoff at 300s", async () => {
    const clock = fakeClock();
    const limiter = new ProviderRateLimiter(clock.options,);
    let attempts = 0;

    const result = await limiter.execute(async () => {
      attempts++;
      if (attempts === 1) { throw httpError(429, 999_999,); }
      return "ok";
    },);

    expect(result,).toBe("ok",);
    expect(clock.sleeps[0],).toBe(300_000,);
  });

  it("propagates non-retryable errors unchanged, without retrying", async () => {
    const clock = fakeClock();
    const limiter = new ProviderRateLimiter(clock.options,);
    const boom = new Error("boom",);
    let attempts = 0;

    let caught: unknown;
    try {
      await limiter.execute(async () => {
        attempts++;
        throw boom;
      },);
    } catch (error) {
      caught = error;
    }

    expect(caught,).toBe(boom,);
    expect(attempts,).toBe(1,);
    expect(limiter.health(),).toBe("ok",);
  });
});

describe("ProviderRateLimiter blocked", () => {
  it("throws SourceBlockedError on 403 and blocks immediately for 15 minutes", async () => {
    const clock = fakeClock();
    const limiter = new ProviderRateLimiter(clock.options,);
    let attempts = 0;

    let caught: unknown;
    try {
      await limiter.execute(async () => {
        attempts++;
        throw httpError(403,);
      },);
    } catch (error) {
      caught = error;
    }

    expect(caught,).toBeInstanceOf(SourceBlockedError,);
    expect(caught,).toMatchObject({ name: "SourceBlockedError", retryAfterMs: 900_000, },);
    expect(attempts,).toBe(1,);
    expect(limiter.health(),).toBe("blocked",);
    expect(limiter.retryAfterMs(),).toBe(900_000,);

    // Blocked execute fails fast without calling upstream.
    await expect(limiter.execute(async () => {
      attempts++;
      return "ok";
    },),).rejects.toThrow(SourceBlockedError,);

    expect(attempts,).toBe(1,);

    clock.advance(900_000,);
    expect(limiter.health(),).toBe("ok",);
    const result = await limiter.execute(async () => "ok");
    expect(result,).toBe("ok",);
  });
});

describe("ProviderRateLimiter cache", () => {
  it("returns undefined on miss and the stored value on hit", () => {
    const clock = fakeClock();
    const limiter = new ProviderRateLimiter(clock.options,);
    const value = { items: [1, 2, 3,], };

    expect(limiter.cacheGet("missing",),).toBeUndefined();
    limiter.cacheSet("key", value,);
    expect(limiter.cacheGet("key",),).toBe(value,);
  });

  it("expires entries after the 5-minute TTL", () => {
    const clock = fakeClock();
    const limiter = new ProviderRateLimiter(clock.options,);

    limiter.cacheSet("key", "value",);
    clock.advance(299_999,);
    expect(limiter.cacheGet("key",),).toBe("value",);

    clock.advance(2,);
    expect(limiter.cacheGet("key",),).toBeUndefined();

    limiter.cacheSet("key", "fresh",);
    expect(limiter.cacheGet("key",),).toBe("fresh",);
  });
});

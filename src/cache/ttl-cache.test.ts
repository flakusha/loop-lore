// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { TtlCache, } from "./ttl-cache";

/** Fresh cache under a manually advanced clock; no real sleeps. */
function fakeCache<V,>(opts?: { maxEntries?: number; defaultTtlMs?: number },) {
  let now = 1_000_000;
  const cache = new TtlCache<V>({
    maxEntries: opts?.maxEntries,
    defaultTtlMs: opts?.defaultTtlMs,
    now: () => now,
  },);

  return {
    cache,
    advance(ms: number,) {
      now += ms;
    },
    setNow(value: number,) {
      now = value;
    },
  };
}

describe("TtlCache expiry", () => {
  test("entries without a TTL never expire by default", () => {
    const { cache, advance, } = fakeCache<string>();
    cache.set("k", "v",);
    advance(365 * 24 * 60 * 60 * 1000,);
    expect(cache.get("k",),).toBe("v",);
    expect(cache.size(),).toBe(1,);
  });

  test("entry expires once its TTL has passed and counts as a miss", () => {
    const { cache, advance, } = fakeCache<string>();
    cache.set("k", "v", 1000,);
    expect(cache.get("k",),).toBe("v",);
    advance(1001,);
    expect(cache.get("k",),).toBeUndefined();
    expect(cache.size(),).toBe(0,);
    expect(cache.stats(),).toEqual({ entries: 0, hits: 1, misses: 1, evictions: 0, },);
  });

  test("size counts live entries only", () => {
    const { cache, advance, } = fakeCache<string>();
    cache.set("a", "1", 1000,);
    cache.set("b", "2",);
    advance(2000,);
    expect(cache.size(),).toBe(1,);
  });

  test("defaultTtlMs applies when set passes none, per-set TTL overrides it", () => {
    const { cache, advance, } = fakeCache<string>({ defaultTtlMs: 500, },);
    cache.set("defaulted", "d",);
    cache.set("override", "o", 5000,);
    advance(600,);
    expect(cache.get("defaulted",),).toBeUndefined();
    expect(cache.get("override",),).toBe("o",);
  });

  test("ttlMs of 0 or less is already expired", () => {
    const { cache, } = fakeCache<string>();
    cache.set("zero", "z", 0,);
    cache.set("negative", "n", -5,);
    expect(cache.get("zero",),).toBeUndefined();
    expect(cache.get("negative",),).toBeUndefined();
    expect(cache.size(),).toBe(0,);
  });

  test("re-setting a key refreshes its TTL", () => {
    const { cache, advance, } = fakeCache<string>();
    cache.set("k", "v1", 1000,);
    advance(900,);
    cache.set("k", "v2", 1000,);
    advance(900,);
    expect(cache.get("k",),).toBe("v2",);
    advance(200,);
    expect(cache.get("k",),).toBeUndefined();
  });

  test("clock moving backwards does not crash or expire early", () => {
    const { cache, setNow, } = fakeCache<string>();
    cache.set("k", "v", 500,);
    setNow(0,);
    expect(cache.get("k",),).toBe("v",);
  });
});

describe("TtlCache eviction", () => {
  test("evicts oldest-inserted first once past maxEntries", () => {
    const { cache, } = fakeCache<string>({ maxEntries: 2, },);
    cache.set("a", "1",);
    cache.set("b", "2",);
    cache.set("c", "3",);
    expect(cache.get("a",),).toBeUndefined();
    expect(cache.get("b",),).toBe("2",);
    expect(cache.get("c",),).toBe("3",);
    expect(cache.stats().evictions,).toBe(1,);
    expect(cache.size(),).toBe(2,);
  });

  test("re-setting a key refreshes its insertion order for eviction", () => {
    const { cache, } = fakeCache<string>({ maxEntries: 2, },);
    cache.set("a", "1",);
    cache.set("b", "2",);
    cache.set("a", "1-updated",);
    cache.set("c", "3",);
    expect(cache.get("a",),).toBe("1-updated",);
    expect(cache.get("b",),).toBeUndefined();
    expect(cache.get("c",),).toBe("3",);
  });

  test("maxEntries of 0 or less is clamped to 1", () => {
    const { cache, } = fakeCache<string>({ maxEntries: 0, },);
    cache.set("a", "1",);
    cache.set("b", "2",);
    expect(cache.size(),).toBe(1,);
    expect(cache.get("b",),).toBe("2",);
  });
});

describe("TtlCache sweep, delete, clear, stats", () => {
  test("sweep removes every expired entry and returns the count", () => {
    const { cache, advance, } = fakeCache<string>();
    cache.set("a", "1", 1000,);
    cache.set("b", "2", 1000,);
    cache.set("c", "3", 100_000,);
    cache.set("d", "4",);
    advance(2000,);
    expect(cache.sweep(),).toBe(2,);
    expect(cache.sweep(),).toBe(0,);
    expect(cache.size(),).toBe(2,);
  });

  test("delete returns true only for a live entry", () => {
    const { cache, advance, } = fakeCache<string>();
    cache.set("k", "v", 1000,);
    expect(cache.delete("k",),).toBe(true,);
    expect(cache.delete("k",),).toBe(false,);
    expect(cache.get("k",),).toBeUndefined();
    cache.set("gone", "v", 1000,);
    advance(2000,);
    expect(cache.delete("gone",),).toBe(false,);
  });

  test("clear drops every entry", () => {
    const { cache, } = fakeCache<string>();
    cache.set("a", "1",);
    cache.set("b", "2",);
    cache.clear();
    expect(cache.size(),).toBe(0,);
    expect(cache.get("a",),).toBeUndefined();
  });

  test("stats tracks hits, misses, evictions, and live entries", () => {
    const { cache, } = fakeCache<string>({ maxEntries: 2, },);
    cache.set("a", "1",);
    cache.set("b", "2",);
    cache.get("a",);
    cache.get("absent",);
    cache.set("c", "3",);
    expect(cache.stats(),).toEqual({ entries: 2, hits: 1, misses: 1, evictions: 1, },);
  });
});

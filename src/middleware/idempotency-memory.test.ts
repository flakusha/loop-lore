// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the in-memory idempotency backend.
 *
 * Exercises the contract that the `idempotent()` factory depends on:
 * get/markInFlight/recordResponse/release/clear are synchronous and
 * getAsync resolves the same lookup; the table backend's hydrate path is
 * verified in `idempotency-table.test.ts`.
 */

import { afterEach, beforeEach, describe, expect, test, vi, } from "bun:test";
import {
  createMemoryBackend,
  IDEMPOTENCY_CACHE_MAX_ENTRIES,
  type InMemoryEntry,
  sweepCache,
} from "./idempotency-memory";

const META = { method: "POST", route: "/api/x", userId: "user-1", };

describe("createMemoryBackend", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  },);

  afterEach(() => {
    vi.useRealTimers();
  },);

  test("returns null for absent keys", () => {
    const backend = createMemoryBackend(60_000,);
    expect(backend.get("k",),).toBeNull();
  });

  test("getAsync resolves the synchronous lookup result", async () => {
    const backend = createMemoryBackend(60_000,);
    expect(await backend.getAsync("k",),).toBeNull();
    backend.markInFlight("k", META,);
    expect((await backend.getAsync("k",))?.inFlight,).toBe(true,);
  });

  test("markInFlight reserves a slot that get returns with inFlight=true", () => {
    const backend = createMemoryBackend(60_000,);
    const entry = backend.markInFlight("k", META,);
    expect(entry.inFlight,).toBe(true,);
    expect(backend.get("k",)?.inFlight,).toBe(true,);
  });

  test("recordResponse transitions the slot from inFlight to completed", () => {
    const backend = createMemoryBackend(60_000,);
    backend.markInFlight("k", META,);
    backend.recordResponse("k", META, {
      status: 201,
      headers: { "x-trace": "t", },
      body: "payload",
      startedAt: Date.now(),
    },);

    const entry = backend.get("k",);
    expect(entry?.inFlight,).toBe(false,);
    expect(entry?.status,).toBe(201,);
    expect(entry?.body,).toBe("payload",);
    expect(entry?.headers["x-trace"],).toBe("t",);
  });

  test("release drops the slot so get returns null", () => {
    const backend = createMemoryBackend(60_000,);
    backend.markInFlight("k", META,);
    backend.release("k", META,);
    expect(backend.get("k",),).toBeNull();
  });

  test("TTL expiry drops completed entries past their TTL", () => {
    const backend = createMemoryBackend(1_000,);
    backend.markInFlight("k", META,);
    backend.recordResponse("k", META, {
      status: 200,
      headers: {},
      body: "ok",
      startedAt: Date.now(),
    },);

    expect(backend.get("k",)?.body,).toBe("ok",);
    // Advance past the 1s TTL — completedAt is captured at recordResponse
    // time, so advancing the system clock by 2s guarantees expiry.
    vi.advanceTimersByTime(2_000,);
    expect(backend.get("k",),).toBeNull();
  });

  test("clear removes every entry (in-flight + completed)", () => {
    const backend = createMemoryBackend(60_000,);
    backend.markInFlight("a", META,);
    backend.recordResponse("b", META, {
      status: 200,
      headers: {},
      body: "ok",
      startedAt: Date.now(),
    },);

    backend.clear();
    expect(backend.get("a",),).toBeNull();
    expect(backend.get("b",),).toBeNull();
  });

  test("cap evicts the oldest completed entries and never an in-flight slot", () => {
    const backend = createMemoryBackend(60_000,);
    backend.markInFlight("live", META,);
    const total = IDEMPOTENCY_CACHE_MAX_ENTRIES + 5;
    for (let i = 0; i < total; i++) {
      backend.markInFlight(`k-${i}`, META,);
      backend.recordResponse(`k-${i}`, META, {
        status: 200,
        headers: {},
        body: "ok",
        startedAt: Date.now(),
      },);

      vi.advanceTimersByTime(1,);
    }

    expect(backend.get("k-0",),).toBeNull();
    expect(backend.get(`k-${total - 1}`,)?.body,).toBe("ok",);
    expect(backend.get("live",)?.inFlight,).toBe(true,);
  });
});

describe("sweepCache", () => {
  test("drops expired completed entries and never touches in-flight slots", () => {
    const now = Date.now();
    const cache = new Map<string, InMemoryEntry>();
    cache.set("expired", {
      status: 200,
      headers: {},
      body: "old",
      inFlight: false,
      startedAt: now - 10_000,
      completedAt: now - 5_000,
    },);

    cache.set("fresh", {
      status: 200,
      headers: {},
      body: "new",
      inFlight: false,
      startedAt: now - 500,
      completedAt: now - 500,
    },);

    cache.set("live", {
      status: 0,
      headers: {},
      body: "",
      inFlight: true,
      startedAt: now - 50_000,
      completedAt: null,
    },);

    sweepCache(cache, 1_000,);

    expect(cache.has("expired",),).toBe(false,);
    expect(cache.has("fresh",),).toBe(true,);
    expect(cache.has("live",),).toBe(true,);
  });
});

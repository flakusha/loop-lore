import { afterEach, beforeEach, describe, expect, test, } from "bun:test";

import type { GiwtResult, } from "../agent/api/types";
import {
  clearGpgUnlockCache,
  DEFAULT_GPG_UNLOCK_TTL_MS,
  gpgUnlockCacheKey,
  gpgUnlockCacheSize,
  isGpgUnlockCached,
  unlockGpg,
} from "./gpg-unlock";
import type { WorkCredentials, WorkPrincipal, } from "./work-credentials";

const principal: WorkPrincipal = { userId: "u1", kind: "user", };

const creds: WorkCredentials = {
  authorName: "Alice",
  authorEmail: "alice@example.com",
  coAuthors: [],
  gpgKeyId: "KEY123",
};

beforeEach(() => clearGpgUnlockCache());
afterEach(() => clearGpgUnlockCache());

describe("unlockGpg", () => {
  test("success caches and second call hits cache", async () => {
    let calls = 0;
    const runner = async (): Promise<GiwtResult> => {
      calls += 1;
      return { code: 0, stdout: "ok", stderr: "", };
    };

    const now = 1000;
    const r1 = await unlockGpg(principal, creds, { runner, now: () => now, },);
    expect(r1.ok,).toBe(true,);
    expect(calls,).toBe(1,);
    const r2 = await unlockGpg(principal, creds, { runner, now: () => now, },);
    expect(r2.ok,).toBe(true,);
    expect(calls,).toBe(1,);
    expect(isGpgUnlockCached(principal, creds.gpgKeyId, () => now,),).toBe(true,);
  });

  test("failure does not cache", async () => {
    const runner = async (): Promise<GiwtResult> => ({ code: 1, stdout: "", stderr: "gpg error", });
    const now = 1000;
    const r = await unlockGpg(principal, creds, { runner, now: () => now, },);
    expect(r.ok,).toBe(false,);
    expect(isGpgUnlockCached(principal, creds.gpgKeyId, () => now,),).toBe(false,);
  });

  test("expiry removes cache", async () => {
    const runner = async (): Promise<GiwtResult> => ({ code: 0, stdout: "ok", stderr: "", });
    await unlockGpg(principal, creds, { runner, now: () => 1000, ttlMs: 10, },);
    expect(isGpgUnlockCached(principal, creds.gpgKeyId, () => 1015,),).toBe(false,);
  });

  test("retries once on cold agent then succeeds", async () => {
    let calls = 0;
    const runner = async (): Promise<GiwtResult> => {
      calls += 1;
      if (calls === 1) { return { code: 1, stdout: "", stderr: "pinentry failed", }; }
      return { code: 0, stdout: "ok", stderr: "", };
    };

    const r = await unlockGpg(principal, creds, { runner, now: () => 1000, },);
    expect(r.ok,).toBe(true,);
    expect(calls,).toBe(2,);
  });

  test("detects signing block failure", async () => {
    const runner = async (): Promise<GiwtResult> => ({ code: 1, stdout: "", stderr: "pinentry: no tty", });
    const r = await unlockGpg(principal, creds, { runner, now: () => 1000, },);
    expect(r.ok,).toBe(false,);
    expect(r.error ?? "",).toContain("blocked",);
  });
});

describe("gpg unlock cache helpers", () => {
  test("default TTL is eight hours", () => {
    expect(DEFAULT_GPG_UNLOCK_TTL_MS,).toBe(8 * 60 * 60 * 1000,);
  });

  test("cache key namespaces by user, kind and key id", () => {
    expect(gpgUnlockCacheKey({ userId: "u1", kind: "user", }, "KEY123",),).toBe("u1\u0000user\u0000KEY123",);
    expect(gpgUnlockCacheKey({ userId: undefined, kind: "agent", }, undefined,),).toBe("\u0000agent\u0000",);
  });

  test("cache size counts live entries and drops on clear", async () => {
    expect(gpgUnlockCacheSize(),).toBe(0,);
    const runner = async (): Promise<GiwtResult> => ({ code: 0, stdout: "ok", stderr: "", });
    await unlockGpg(principal, creds, { runner, now: () => 1000, },);
    expect(gpgUnlockCacheSize(),).toBe(1,);
    clearGpgUnlockCache();
    expect(gpgUnlockCacheSize(),).toBe(0,);
  });
});

describe("cache primitives", () => {
  test("default TTL keeps an unlock for the full default window", async () => {
    const runner = async (): Promise<GiwtResult> => ({ code: 0, stdout: "ok", stderr: "", });
    const base = 10_000;
    await unlockGpg(principal, creds, { runner, now: () => base, },);
    expect(isGpgUnlockCached(principal, creds.gpgKeyId, () => base + DEFAULT_GPG_UNLOCK_TTL_MS - 1,),).toBe(true,);
    expect(isGpgUnlockCached(principal, creds.gpgKeyId, () => base + DEFAULT_GPG_UNLOCK_TTL_MS,),).toBe(false,);
  });

  test("cache key separates principal and key id", () => {
    const key = gpgUnlockCacheKey(principal, "KEY123",);
    expect(key,).toBe(gpgUnlockCacheKey({ userId: "u1", kind: "user", }, "KEY123",),);
    expect(key,).not.toBe(gpgUnlockCacheKey({ userId: "u2", kind: "user", }, "KEY123",),);
    expect(key,).not.toBe(gpgUnlockCacheKey({ userId: "u1", kind: "external-agent", }, "KEY123",),);
    expect(key,).not.toBe(gpgUnlockCacheKey(principal, "KEY456",),);
    expect(key,).not.toBe(gpgUnlockCacheKey(principal, undefined,),);
  });

  test("cache size tracks unlocks and expiry eviction", async () => {
    const runner = async (): Promise<GiwtResult> => ({ code: 0, stdout: "ok", stderr: "", });
    expect(gpgUnlockCacheSize(),).toBe(0,);
    await unlockGpg(principal, creds, { runner, now: () => 1000, ttlMs: 10, },);
    await unlockGpg({ userId: "u2", kind: "user", }, creds, { runner, now: () => 1000, ttlMs: 10, },);
    expect(gpgUnlockCacheSize(),).toBe(2,);
    expect(isGpgUnlockCached(principal, creds.gpgKeyId, () => 1020,),).toBe(false,);
    expect(gpgUnlockCacheSize(),).toBe(1,);
  });
});

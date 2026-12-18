import { afterEach, beforeEach, describe, expect, test, } from "bun:test";

import type { GiwtResult, } from "../agent/api/types";
import { clearGpgUnlockCache, isGpgUnlockCached, unlockGpg, } from "./gpg-unlock";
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

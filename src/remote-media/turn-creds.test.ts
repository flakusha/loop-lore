// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for ephemeral TURN credentials (coturn use-auth-secret).
 * Deterministic: fixed secret/user/now, expected HMAC computed in-test.
 */
import { describe, expect, it, } from "bun:test";
import { createHmac, } from "node:crypto";
import { mintEphemeralTurnCredentials, } from "./turn-creds";

const NOW_MS = 1700000000000;
const SECRET = "test-secret";

describe("mintEphemeralTurnCredentials", () => {
  it("mints coturn use-auth-secret credentials (known vector)", () => {
    const creds = mintEphemeralTurnCredentials(SECRET, "user-42", 3600, NOW_MS,);
    const expectedUsername = "1700003600:user-42";
    const expectedCredential = createHmac("sha1", SECRET,)
      .update(expectedUsername,)
      .digest("base64",);

    expect(creds.expiresAtSec,).toBe(1700003600,);
    expect(creds.username,).toBe(expectedUsername,);
    expect(creds.credential,).toBe(expectedCredential,);
    // Hard-coded pin for the same vector (secret "test-secret").
    expect(creds.credential,).toBe("jhulFS74F46a0b8qizcSNbLS4Ag=",);
  });

  it("floors nowMs to seconds before adding the TTL", () => {
    const creds = mintEphemeralTurnCredentials(SECRET, "alice", 60, NOW_MS + 999,);
    expect(creds.expiresAtSec,).toBe(1700000000 + 60,);
    expect(creds.username,).toBe("1700000060:alice",);
  });

  it("defaults nowMs to the current time", () => {
    const before = Math.floor(Date.now() / 1000,);
    const creds = mintEphemeralTurnCredentials(SECRET, "alice", 3600,);
    const after = Math.floor(Date.now() / 1000,);
    expect(creds.expiresAtSec,).toBeGreaterThanOrEqual(before + 3600,);
    expect(creds.expiresAtSec,).toBeLessThanOrEqual(after + 3600,);
    expect(creds.username.startsWith(`${creds.expiresAtSec}:alice`,),).toBe(true,);
  });

  it("throws TypeError (secret-free) for an empty secret", () => {
    expect(() => mintEphemeralTurnCredentials("", "alice", 3600, NOW_MS,)).toThrow(TypeError,);
    try {
      mintEphemeralTurnCredentials("", "alice", 3600, NOW_MS,);
    } catch (error) {
      expect((error as Error).message,).not.toContain(SECRET,);
    }
  });

  it("throws TypeError for empty userId and userIds with ':', whitespace, or controls", () => {
    const badUserIds = [
      "",
      "a:b",
      "a b",
      " a",
      "a ",
      "a\tb",
      "a\nb",
      `a${String.fromCharCode(1,)}b`,
      `a${String.fromCharCode(0x7f,)}b`,
    ];

    for (const userId of badUserIds) {
      expect(
        () => mintEphemeralTurnCredentials(SECRET, userId, 3600, NOW_MS,),
      ).toThrow(TypeError,);
    }
  });

  it("asserts ttlSec is finite and positive", () => {
    for (const ttl of [0, -1, Number.NaN, Number.POSITIVE_INFINITY,]) {
      expect(
        () => mintEphemeralTurnCredentials(SECRET, "alice", ttl, NOW_MS,),
      ).toThrow(TypeError,);
    }
  });

  it("error messages never contain the secret", () => {
    const calls: Array<() => unknown> = [
      () => mintEphemeralTurnCredentials(SECRET, "a:b", 3600, NOW_MS,),
      () => mintEphemeralTurnCredentials(SECRET, "alice", 0, NOW_MS,),
      () => mintEphemeralTurnCredentials(SECRET, "", 3600, NOW_MS,),
    ];

    for (const call of calls) {
      try {
        call();
        throw new Error("expected throw",);
      } catch (error) {
        expect((error as Error).message,).not.toContain(SECRET,);
      }
    }
  });
});

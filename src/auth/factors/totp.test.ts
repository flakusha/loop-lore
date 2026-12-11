// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RFC 6238 / RFC 4648 vectors for the TOTP primitives.
 */
import { describe, expect, test, } from "bun:test";
import {
  base32Decode,
  base32Encode,
  buildOtpauthUri,
  generateTotpSecret,
  hotp,
  isTotpCode,
  matchTotp,
  totp,
  TOTP_DIGITS,
  TOTP_SECRET_BYTES,
  TOTP_STEP_SECONDS,
  TOTP_WINDOW,
} from "./totp";

/** RFC 6238 SHA-1 test secret: the ASCII bytes of "12345678901234567890". */
const RFC_SECRET = new TextEncoder().encode("12345678901234567890",);

describe("RFC 6238 SHA-1 vectors (8 digits)", () => {
  const vectors: Array<[number, string,]> = [
    [59, "94287082",],
    [1_111_111_109, "07081804",],
    [1_111_111_111, "14050471",],
    [1_234_567_890, "89005924",],
    [2_000_000_000, "69279037",],
    [20_000_000_000, "65353130",],
  ];

  for (const [seconds, expected,] of vectors) {
    test(`T=${seconds} -> ${expected}`, () => {
      expect(totp(RFC_SECRET, seconds * 1000, 8,),).toBe(expected,);
    });
  }

  test("6-digit codes are the low-order slice of the 8-digit code", () => {
    const eight = totp(RFC_SECRET, 59_000, 8,);
    expect(hotp(RFC_SECRET, 1,),).toBe(eight.slice(-6,),);
    expect(hotp(RFC_SECRET, 1, 6,),).toHaveLength(6,);
  });
});

describe("base32 (RFC 4648)", () => {
  const vectors: Array<[string, string,]> = [
    ["", "",],
    ["f", "MY",],
    ["fo", "MZXQ",],
    ["foo", "MZXW6",],
    ["foob", "MZXW6YQ",],
    ["fooba", "MZXW6YTB",],
    ["foobar", "MZXW6YTBOI",],
  ];

  for (const [plain, encoded,] of vectors) {
    test(`"${plain}" <-> "${encoded}"`, () => {
      const bytes = new TextEncoder().encode(plain,);
      expect(base32Encode(bytes,),).toBe(encoded,);
      expect(base32Decode(encoded,),).toEqual(bytes,);
    });
  }

  test("decode is case-insensitive and ignores padding, spaces and dashes", () => {
    expect(base32Decode("mz xw6-ytb oi======",),).toEqual(new TextEncoder().encode("foobar",),);
  });

  test("decode rejects characters outside the alphabet", () => {
    expect(() => base32Decode("MZXW6!",)).toThrow(RangeError,);
    expect(() => base32Decode("MZXW6018",)).toThrow(RangeError,);
  });

  test("generated secrets round-trip at full entropy", () => {
    const secret = generateTotpSecret((size,) => new Uint8Array(size,).fill(7,));
    expect(base32Decode(secret,),).toHaveLength(TOTP_SECRET_BYTES,);
    expect(base32Encode(base32Decode(secret,),),).toBe(secret,);
  });
});

describe("matchTotp window", () => {
  const t0 = 1_700_000_000_000;

  test("accepts the current step and one step either side", () => {
    const key = RFC_SECRET;
    expect(matchTotp(key, totp(key, t0,), t0,),).toBe(Math.floor(t0 / 30_000,),);
    expect(matchTotp(key, totp(key, t0 - 30_000,), t0,),).not.toBeNull();
    expect(matchTotp(key, totp(key, t0 + 30_000,), t0,),).not.toBeNull();
  });

  test("rejects codes two steps away and wrong codes", () => {
    expect(matchTotp(RFC_SECRET, totp(RFC_SECRET, t0 + 60_000,), t0,),).toBeNull();
    expect(matchTotp(RFC_SECRET, totp(RFC_SECRET, t0 - 60_000,), t0,),).toBeNull();
    expect(matchTotp(RFC_SECRET, "000000", t0,),).toBeNull();
  });

  test("non-code shapes never match", () => {
    expect(isTotpCode("123456",),).toBe(true,);
    expect(isTotpCode("12345",),).toBe(false,);
    expect(isTotpCode("12345a",),).toBe(false,);
    expect(matchTotp(RFC_SECRET, "12345", t0,),).toBeNull();
  });
});

describe("buildOtpauthUri", () => {
  test("carries the fixed SHA1/6/30 profile and encodes the label", () => {
    const uri = buildOtpauthUri({
      issuer: "Loop Lore",
      account: "user@example.com",
      secret: "JBSWY3DPEHPK3PXP",
    },);

    expect(uri.startsWith("otpauth://totp/Loop%20Lore:user%40example.com?",),).toBe(true,);
    const query = new URLSearchParams(uri.split("?",)[1],);
    expect(query.get("secret",),).toBe("JBSWY3DPEHPK3PXP",);
    expect(query.get("issuer",),).toBe("Loop Lore",);
    expect(query.get("algorithm",),).toBe("SHA1",);
    expect(query.get("digits",),).toBe("6",);
    expect(query.get("period",),).toBe("30",);
  });
});

describe("fixed TOTP profile constants", () => {
  const stepMs = TOTP_STEP_SECONDS * 1000;
  const t0 = 1_700_000_000_000;
  const stepStart = Math.floor(t0 / stepMs,) * stepMs;

  test("digit count governs code shape", () => {
    expect(TOTP_DIGITS,).toBe(6,);
    expect(totp(RFC_SECRET, t0,),).toHaveLength(TOTP_DIGITS,);
    expect(isTotpCode("1".repeat(TOTP_DIGITS,),),).toBe(true,);
    expect(isTotpCode("1".repeat(TOTP_DIGITS - 1,),),).toBe(false,);
    expect(isTotpCode("1".repeat(TOTP_DIGITS + 1,),),).toBe(false,);
  });

  test("step length governs which instants share a code", () => {
    expect(TOTP_STEP_SECONDS,).toBe(30,);
    const step = Math.floor(stepStart / stepMs,);
    expect(matchTotp(RFC_SECRET, totp(RFC_SECRET, stepStart,), stepStart + stepMs - 1,),).toBe(step,);
    expect(matchTotp(RFC_SECRET, totp(RFC_SECRET, stepStart + stepMs,), stepStart + stepMs,),).toBe(step + 1,);
  });

  test("window governs accepted drift in steps", () => {
    expect(TOTP_WINDOW,).toBe(1,);
    expect(matchTotp(RFC_SECRET, totp(RFC_SECRET, t0 + TOTP_WINDOW * stepMs,), t0,),).not.toBeNull();
    expect(matchTotp(RFC_SECRET, totp(RFC_SECRET, t0 - TOTP_WINDOW * stepMs,), t0,),).not.toBeNull();
    expect(matchTotp(RFC_SECRET, totp(RFC_SECRET, t0 + (TOTP_WINDOW + 1) * stepMs,), t0,),).toBeNull();
    expect(matchTotp(RFC_SECRET, totp(RFC_SECRET, t0 - (TOTP_WINDOW + 1) * stepMs,), t0,),).toBeNull();
  });
});

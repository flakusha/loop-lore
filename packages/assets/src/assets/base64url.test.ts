// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the asset base64url codec.
 *
 * Covers RFC 4648 §5 unpadded encoding, padding-tolerant decoding, the
 * base64url alphabet swap, and round-trips over byte patterns that force
 * every base64 index (including `+`/`/` and `=` padding).
 */

import { describe, expect, test, } from "bun:test";
import { base64urlDecode, base64urlEncode, } from "./base64url";

const ENCODER = new TextEncoder();

/** Standard-alphabet strict decode of a base64url string. */
function decodeUrlSafe(encoded: string,): Uint8Array {
  const standard = encoded.replaceAll("-", "+",).replaceAll("_", "/",);
  return Uint8Array.from(atob(standard,), (c,) => c.charCodeAt(0,),);
}

describe("base64urlEncode", () => {
  test("encodes RFC 4648 §5 vectors unpadded", () => {
    expect(base64urlEncode(ENCODER.encode("foo",),),).toBe("Zm9v",);
    expect(base64urlEncode(ENCODER.encode("foobar",),),).toBe("Zm9vYmFy",);
  });

  test("strips padding for 2- and 1-byte remainders", () => {
    // "fo" -> "Zm8=" ; "f" -> "Zg=="
    expect(base64urlEncode(ENCODER.encode("fo",),),).toBe("Zm8",);
    expect(base64urlEncode(ENCODER.encode("f",),),).toBe("Zg",);
    expect(base64urlEncode(ENCODER.encode("",),),).toBe("",);
  });

  test("maps + and / to - and _", () => {
    // 62 -> '+' -> '-' ; 63 -> '/' -> '_'
    expect(base64urlEncode(Uint8Array.from([0xfb, 0xef, 0xbe,],),),).toBe("----",);
    expect(base64urlEncode(Uint8Array.from([0xfb, 0xff, 0xbf,],),),).toBe("-_-_",);
    expect(base64urlEncode(Uint8Array.from([0xfb, 0xef, 0xbe,],),),).not.toMatch(/[+/=]/,);
  });

  test("round-trips byte strings of every padding remainder", () => {
    for (let len = 0; len <= 8; len++) {
      const data = Uint8Array.from(Array.from({ length: len, }, (_, i,) => (i * 37 + 11) % 256,),);
      const encoded = base64urlEncode(data,);
      expect(encoded,).not.toMatch(/[+/=]/,);
      expect(Array.from(decodeUrlSafe(encoded,),),).toEqual(Array.from(data,),);
    }
  });
});

describe("base64urlDecode", () => {
  test("decodes RFC 4648 §5 vectors", () => {
    expect(Array.from(base64urlDecode("Zm9v",),),).toEqual(Array.from(ENCODER.encode("foo",),),);
    expect(Array.from(base64urlDecode("Zm9vYmFy",),),).toEqual(Array.from(ENCODER.encode("foobar",),),);
  });

  test("tolerates missing padding", () => {
    expect(Array.from(base64urlDecode("Zm8",),),).toEqual(Array.from(ENCODER.encode("fo",),),);
    expect(Array.from(base64urlDecode("Zg",),),).toEqual(Array.from(ENCODER.encode("f",),),);
    expect(base64urlDecode("",).length,).toBe(0,);
  });

  test("accepts correctly padded input", () => {
    expect(Array.from(base64urlDecode("Zm8=",),),).toEqual(Array.from(ENCODER.encode("fo",),),);
    expect(Array.from(base64urlDecode("Zg==",),),).toEqual(Array.from(ENCODER.encode("f",),),);
  });

  test("maps - and _ back to the standard alphabet", () => {
    expect(Array.from(base64urlDecode("----",),),).toEqual([0xfb, 0xef, 0xbe,],);
    expect(Array.from(base64urlDecode("-_-_",),),).toEqual([0xfb, 0xff, 0xbf,],);
  });

  test("round-trips the encoder", () => {
    const data = Uint8Array.from([0x00, 0xff, 0x10, 0x80, 0x63, 0x7f,],);
    expect(Array.from(base64urlDecode(base64urlEncode(data,),),),).toEqual(Array.from(data,),);
  });
});

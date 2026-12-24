// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the pure MediaMTX WHIP/WHEP URL helpers. No I/O, no env — every
 * case passes explicit strings, safe under parallel runs.
 */
import { describe, expect, it, } from "bun:test";
import { buildWhepUrl, buildWhipUrl, isValidStreamKey, } from "./mediamtx";

describe("isValidStreamKey", () => {
  it("accepts the documented charset within bounds", () => {
    expect(isValidStreamKey("cam-1",),).toBe(true,);
    expect(isValidStreamKey("Room_A9",),).toBe(true,);
    expect(isValidStreamKey("a".repeat(64,),),).toBe(true,);
  });

  it("rejects empty, overlong, and path-like keys", () => {
    expect(isValidStreamKey("",),).toBe(false,);
    expect(isValidStreamKey("a".repeat(65,),),).toBe(false,);
    expect(isValidStreamKey("a/b",),).toBe(false,);
    expect(isValidStreamKey("../x",),).toBe(false,);
    expect(isValidStreamKey("a b",),).toBe(false,);
    expect(isValidStreamKey("a?b=1",),).toBe(false,);
  });
});

describe("buildWhipUrl / buildWhepUrl joins", () => {
  it("joins base and stream key with a single slash", () => {
    expect(buildWhipUrl("https://mtx.example/whip", "cam-1",),).toBe(
      "https://mtx.example/whip/cam-1",
    );

    expect(buildWhepUrl("http://localhost:8889/whep", "cam-1",),).toBe(
      "http://localhost:8889/whep/cam-1",
    );
  });

  it("collapses trailing slashes on the base", () => {
    expect(buildWhipUrl("https://mtx.example/whip/", "cam-1",),).toBe(
      "https://mtx.example/whip/cam-1",
    );

    expect(buildWhipUrl("https://mtx.example/whip///", "cam-1",),).toBe(
      "https://mtx.example/whip/cam-1",
    );

    expect(buildWhepUrl("http://localhost:8889", "cam-1",),).toBe("http://localhost:8889/cam-1",);
  });

  it("rejects invalid stream keys", () => {
    expect(buildWhipUrl("https://mtx.example/whip", "a/b",),).toBeNull();
    expect(buildWhepUrl("https://mtx.example/whep", "",),).toBeNull();
  });
});

describe("invalid bases fail closed", () => {
  const badBases = [
    "",
    "not a url",
    "mtx.example/whip",
    "ftp://mtx.example/whip",
    "https://user:pass@mtx.example/whip",
    "https://mtx.example/whip?token=secret",
    "https://mtx.example/whip#frag",
    "https://mtx.example/whi p",
  ];

  it("buildWhipUrl rejects credentialed/query/fragment/non-http bases", () => {
    for (const base of badBases) {
      expect(buildWhipUrl(base, "cam-1",),).toBeNull();
    }
  });

  it("buildWhepUrl rejects the same bases", () => {
    for (const base of badBases) {
      expect(buildWhepUrl(base, "cam-1",),).toBeNull();
    }
  });
});

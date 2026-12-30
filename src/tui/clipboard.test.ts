// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Tests for the OSC 52 clipboard helper (no real terminal writes). */
import { describe, expect, it, } from "bun:test";
import { MAX_CLIPBOARD_BYTES, osc52Sequence, writeClipboard, } from "./clipboard";

function decodeSequence(sequence: string,): string {
  const match = /^\x1b\]52;c;([A-Za-z0-9+/=]+)\x07$/.exec(sequence,);
  expect(match,).not.toBeNull();
  return Buffer.from(match![1]!, "base64",).toString("utf8",);
}

describe("osc52Sequence", () => {
  it("encodes ASCII as exact base64", () => {
    expect(osc52Sequence("hi",),).toBe("\x1b]52;c;aGk=\x07",);
  });

  it("round-trips UTF-8 text and control bytes safely", () => {
    const text = "こんにちは 🎭 \x1b[31mnot an escape\x1b[0m";
    const sequence = osc52Sequence(text,);
    expect(decodeSequence(sequence,),).toBe(text,);
    expect(sequence,).not.toContain("\x1b[31m",);
  });
});

describe("writeClipboard", () => {
  it("writes through the injected writer and reports UTF-8 byte count", () => {
    let written = "";
    const result = writeClipboard("🎭", (data,) => {
      written += data;
      return true;
    },);

    expect(result,).toEqual({ ok: true, bytes: 4, },);
    expect(decodeSequence(written,),).toBe("🎭",);
  });

  it("rejects oversized payloads without writing anything or truncating", () => {
    let calls = 0;
    const text = "é".repeat(MAX_CLIPBOARD_BYTES / 2 + 1,);
    const result = writeClipboard(text, () => {
      calls++;
    },);

    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toContain("too large",); }
    expect(calls,).toBe(0,);
  });

  it("accepts a payload exactly at the byte cap", () => {
    let calls = 0;
    const result = writeClipboard("a".repeat(MAX_CLIPBOARD_BYTES,), () => {
      calls++;
    },);

    expect(result,).toEqual({ ok: true, bytes: MAX_CLIPBOARD_BYTES, },);
    expect(calls,).toBe(1,);
  });

  it("reports writer failures as a clear result", () => {
    const result = writeClipboard("hi", () => {
      throw new Error("broken pipe",);
    },);

    expect(result,).toEqual({ ok: false, error: "broken pipe", },);
  });
});

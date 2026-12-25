// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import {
  decodeHarnessRunCursor,
  encodeHarnessRunCursor,
  type HarnessRunListCursor,
} from "./run-history-db";

const CURSOR: HarnessRunListCursor = {
  startedAt: "2026-12-25T01:02:03.000Z",
  createdAt: "2026-12-25T01:02:04.000Z",
  id: "run-123",
};

describe("harness run cursor codec", () => {
  test("encode/decode round-trips the keyset position", () => {
    const token = encodeHarnessRunCursor(CURSOR,);
    expect(token.length,).toBeGreaterThan(0,);
    expect(decodeHarnessRunCursor(token,),).toEqual(CURSOR,);
  });

  test("decode drops fields outside the cursor shape", () => {
    const token = Buffer.from(
      JSON.stringify({ ...CURSOR, extra: "drop-me", },),
      "utf8",
    ).toString("base64url",);

    expect(decodeHarnessRunCursor(token,),).toEqual(CURSOR,);
  });

  test("decode rejects absent, garbage, and non-JSON tokens", () => {
    expect(decodeHarnessRunCursor(undefined,),).toBeNull();
    expect(decodeHarnessRunCursor("",),).toBeNull();
    expect(decodeHarnessRunCursor("!!!not-base64!!!",),).toBeNull();
    const notJson = Buffer.from("plain text", "utf8",).toString("base64url",);
    expect(decodeHarnessRunCursor(notJson,),).toBeNull();
    const scalar = Buffer.from("42", "utf8",).toString("base64url",);
    expect(decodeHarnessRunCursor(scalar,),).toBeNull();
  });

  test("decode rejects cursors with missing, empty, or non-string fields", () => {
    const forge = (value: unknown,) => Buffer.from(JSON.stringify(value,), "utf8",).toString("base64url",);
    expect(decodeHarnessRunCursor(forge({ createdAt: "c", id: "i", },),),).toBeNull();
    expect(decodeHarnessRunCursor(forge({ ...CURSOR, id: "", },),),).toBeNull();
    expect(decodeHarnessRunCursor(forge({ ...CURSOR, startedAt: 7, },),),).toBeNull();
  });

  test("decode rejects tokens over the 512-byte cap", () => {
    const oversized = { ...CURSOR, id: "r".repeat(600,), };
    const token = Buffer.from(JSON.stringify(oversized,), "utf8",).toString("base64url",);
    expect(decodeHarnessRunCursor(token,),).toBeNull();
  });
});

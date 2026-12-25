// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct tests for export-shared helpers: pretty JSON formatting and
 * sha256 checksum recording.
 */
import { describe, expect, test, } from "bun:test";

import { addChecksum, prettyJson, } from "./helpers";

const SHA256_HELLO = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

describe("prettyJson", () => {
  test("formats objects with two-space indentation", () => {
    expect(prettyJson({ a: 1, nested: { b: [1, 2,], }, },),).toBe(
      JSON.stringify({ a: 1, nested: { b: [1, 2,], }, }, null, 2,),
    );
  });

  test("formats arrays and primitive values", () => {
    expect(prettyJson(["x", { y: true, },],),).toBe(JSON.stringify(["x", { y: true, },], null, 2,),);
    expect(prettyJson("hi",),).toBe('"hi"',);
    expect(prettyJson(null,),).toBe("null",);
  });

  test("falls back to an empty object for unserializable values", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(prettyJson(circular,),).toBe("{}",);
  });
});

describe("addChecksum", () => {
  test("records a sha256-prefixed digest for a string artifact", () => {
    const checksums: Record<string, string> = {};
    addChecksum(checksums, "chats/chat-1.json", "hello",);
    expect(checksums,).toEqual({ "chats/chat-1.json": `sha256:${SHA256_HELLO}`, },);
  });

  test("hashes Buffer and Uint8Array contents identically to the string", () => {
    const checksums: Record<string, string> = {};
    addChecksum(checksums, "buffer.txt", Buffer.from("hello",),);
    addChecksum(checksums, "bytes.bin", new Uint8Array(Buffer.from("hello",),),);
    expect(checksums["buffer.txt"],).toBe(`sha256:${SHA256_HELLO}`,);
    expect(checksums["bytes.bin"],).toBe(`sha256:${SHA256_HELLO}`,);
  });

  test("preserves unrelated entries and returns nothing", () => {
    const checksums: Record<string, string> = { "manifest.json": "sha256:keep", };
    const result = addChecksum(checksums, "worlds/world-1.json", "hello",);
    expect(result,).toBeUndefined();
    expect(checksums["manifest.json"],).toBe("sha256:keep",);
    expect(checksums["worlds/world-1.json"],).toBe(`sha256:${SHA256_HELLO}`,);
  });
});

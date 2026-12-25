// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  normalizePromptInput,
  resolveAdditionalDirectories,
} from "./acp-content";
import { HarnessAcpError, type HarnessPromptInput, } from "./adapter-types";

const MAX_TEXT_BYTES = 200_000;
const MAX_DATA_CHARS = 600_000;
const MAX_FIELD_CHARS = 256;
const MAX_URI_CHARS = 2_048;

const BASE64_DATA = "aGVsbG8=";

/** Pass an intentionally over-specified prompt payload through the runtime validator. */
function normalizeExtraFields(input: unknown,): ReturnType<typeof normalizePromptInput> {
  return normalizePromptInput(input as HarnessPromptInput,);
}

/** Assert a `prompt`-kind rejection with an exact, payload-free message. */
function expectPromptError(input: unknown, message: string,): void {
  try {
    normalizePromptInput(input as HarnessPromptInput,);
  } catch (error) {
    expect(error,).toBeInstanceOf(HarnessAcpError,);
    const acpError = error as HarnessAcpError;
    expect(acpError.kind,).toBe("prompt",);
    expect(acpError.message,).toBe(message,);
    return;
  }

  throw new Error(`expected prompt error: ${message}`,);
}

describe("resolveAdditionalDirectories", () => {
  test("returns an empty list for undefined and empty input", () => {
    expect(resolveAdditionalDirectories(undefined,),).toEqual([],);
    expect(resolveAdditionalDirectories([],),).toEqual([],);
  });

  test("returns absolute roots verbatim as a fresh array", () => {
    const dirs = ["/tmp/work-one", "/home/user/project",];
    const result = resolveAdditionalDirectories(dirs,);
    expect(result,).toEqual(dirs,);
    expect(result,).not.toBe(dirs,);
  });

  test("rejects a relative path with kind session", () => {
    expect(() => resolveAdditionalDirectories(["relative/path",],)).toThrow(HarnessAcpError,);

    try {
      resolveAdditionalDirectories(["relative/path",],);
    } catch (error) {
      expect((error as HarnessAcpError).kind,).toBe("session",);
      expect((error as HarnessAcpError).message,).toBe(
        'additionalDirectories must be absolute paths (got "relative/path")',
      );
    }
  });

  test("rejects blank, empty and non-string entries after a valid one", () => {
    for (const bad of ["", "   ", 42, null, undefined,]) {
      let caught: unknown;
      try {
        resolveAdditionalDirectories(["/tmp/ok", bad as unknown as string,],);
      } catch (error) {
        caught = error;
      }

      expect(caught,).toBeInstanceOf(HarnessAcpError,);
      expect((caught as HarnessAcpError).kind,).toBe("session",);
      expect((caught as HarnessAcpError).message,).toBe(
        `additionalDirectories must be absolute paths (got "${String(bad,)}")`,
      );
    }
  });
});

describe("normalizePromptInput — string and block envelope", () => {
  test("wraps a string in exactly one text block", () => {
    expect(normalizePromptInput("hello",),).toEqual([{ type: "text", text: "hello", },],);
    expect(normalizePromptInput("",),).toEqual([{ type: "text", text: "", },],);
  });

  test("accepts exactly 32 text blocks and rejects 0 or 33", () => {
    const blocks = Array.from({ length: 32, }, (_, i,) => ({ type: "text" as const, text: `b${i}`, }),);
    const result = normalizePromptInput(blocks,);
    expect(result,).toHaveLength(32,);
    expect(result[31],).toEqual({ type: "text", text: "b31", },);

    expectPromptError([], "prompt must carry 1..32 content blocks",);
    expectPromptError([...blocks, { type: "text", text: "extra", },], "prompt must carry 1..32 content blocks",);
  });

  test("enforces UTF-8 byte length on text, not character count", () => {
    const twoByte = "é";
    expect(normalizePromptInput(twoByte.repeat(MAX_TEXT_BYTES / 2,),),).toEqual([
      { type: "text", text: twoByte.repeat(MAX_TEXT_BYTES / 2,), },
    ],);

    expectPromptError(twoByte.repeat(MAX_TEXT_BYTES / 2 + 1,), "invalid text content block",);
    expect(normalizePromptInput("a".repeat(MAX_TEXT_BYTES,),),).toHaveLength(1,);
    expectPromptError("a".repeat(MAX_TEXT_BYTES + 1,), "invalid text content block",);
  });

  test("enforces the 1 MB serialized byte budget across blocks", () => {
    const bigText = "a".repeat(MAX_TEXT_BYTES,);
    const four = Array.from({ length: 4, }, () => ({ type: "text" as const, text: bigText, }),);
    expect(normalizePromptInput(four,),).toHaveLength(4,);

    const five = Array.from({ length: 5, }, () => ({ type: "text" as const, text: bigText, }),);
    expectPromptError(five, "prompt content exceeds the byte budget",);
  });
});

describe("normalizePromptInput — text blocks", () => {
  test("copies only the text field", () => {
    expect(normalizeExtraFields([{ type: "text", text: "hi", extra: "dropped", },],),).toEqual([
      { type: "text", text: "hi", },
    ],);
  });

  test("rejects non-record blocks with a fixed message", () => {
    for (const bad of [null, undefined, "text", 42, true,]) {
      expectPromptError([bad,], "invalid prompt content block",);
    }
  });

  test("rejects missing or non-string text", () => {
    expectPromptError([{ type: "text", },], "invalid text content block",);
    expectPromptError([{ type: "text", text: 123, },], "invalid text content block",);
    expectPromptError([{ type: "text", text: null, },], "invalid text content block",);
  });
});

describe("normalizePromptInput — image blocks", () => {
  test("accepts the four supported image MIME types and drops extra fields", () => {
    for (const mimeType of ["image/png", "image/jpeg", "image/gif", "image/webp",]) {
      expect(normalizeExtraFields([{ type: "image", data: BASE64_DATA, mimeType, extra: "x", },],),).toEqual([
        { type: "image", data: BASE64_DATA, mimeType, },
      ],);
    }
  });

  test("preserves a bounded uri", () => {
    expect(normalizePromptInput([{
      type: "image",
      data: BASE64_DATA,
      mimeType: "image/png",
      uri: "file:///tmp/pic.png",
    },],),).toEqual([{
      type: "image",
      data: BASE64_DATA,
      mimeType: "image/png",
      uri: "file:///tmp/pic.png",
    },],);
  });

  test("rejects unsupported MIME and invalid or oversized data", () => {
    for (
      const mimeType of [
        "image/svg+xml",
        "IMAGE/PNG",
        "application/octet-stream",
        "",
        "x".repeat(MAX_FIELD_CHARS + 1,),
      ]
    ) {
      expectPromptError([{ type: "image", data: BASE64_DATA, mimeType, },], "invalid image content block",);
    }

    expectPromptError([{ type: "image", mimeType: "image/png", },], "invalid image content block",);
    expectPromptError([{ type: "image", data: "", mimeType: "image/png", },], "invalid image content block",);
    expectPromptError(
      [{ type: "image", data: "not base64!", mimeType: "image/png", },],
      "invalid image content block",
    );

    expect(normalizePromptInput([{
      type: "image",
      data: "A".repeat(MAX_DATA_CHARS,),
      mimeType: "image/png",
    },],),).toHaveLength(1,);

    expectPromptError([{
      type: "image",
      data: "A".repeat(MAX_DATA_CHARS + 1,),
      mimeType: "image/png",
    },], "invalid image content block",);
  });

  test("rejects a present but invalid uri", () => {
    for (const uri of ["", null, 42, "x".repeat(MAX_URI_CHARS + 1,),]) {
      expectPromptError([{ type: "image", data: BASE64_DATA, mimeType: "image/png", uri, },], "invalid image uri",);
    }
  });
});

describe("normalizePromptInput — resource blocks", () => {
  test("accepts text XOR blob and preserves optional mimeType", () => {
    expect(normalizeExtraFields([{
      type: "resource",
      resource: { uri: "file:///a.txt", text: "hello", mimeType: "text/plain", extra: "x", },
    },],),).toEqual([{
      type: "resource",
      resource: { uri: "file:///a.txt", text: "hello", mimeType: "text/plain", },
    },],);

    expect(normalizePromptInput([{
      type: "resource",
      resource: { uri: "file:///a.bin", blob: BASE64_DATA, },
    },],),).toEqual([{
      type: "resource",
      resource: { uri: "file:///a.bin", blob: BASE64_DATA, },
    },],);
  });

  test("rejects missing resource, bad uri, both or neither text/blob", () => {
    for (
      const bad of [
        { type: "resource", },
        { type: "resource", resource: "nope", },
        { type: "resource", resource: { text: "hi", }, },
        { type: "resource", resource: { uri: "", text: "hi", }, },
        { type: "resource", resource: { uri: "x".repeat(MAX_URI_CHARS + 1,), text: "hi", }, },
        { type: "resource", resource: { uri: "file:///a", }, },
        { type: "resource", resource: { uri: "file:///a", text: "hi", blob: BASE64_DATA, }, },
        { type: "resource", resource: { uri: "file:///a", text: "a".repeat(MAX_TEXT_BYTES + 1,), }, },
        { type: "resource", resource: { uri: "file:///a", blob: "A".repeat(MAX_DATA_CHARS + 1,), }, },
      ]
    ) {
      expectPromptError([bad,], "invalid resource content block",);
    }
  });
});

describe("normalizePromptInput — resource_link blocks", () => {
  test("copies bounded optional metadata including size 0", () => {
    expect(normalizeExtraFields([{
      type: "resource_link",
      uri: "file:///doc.md",
      name: "doc.md",
      mimeType: "text/markdown",
      title: "Doc",
      description: "Notes",
      size: 0,
      extra: "dropped",
    },],),).toEqual([{
      type: "resource_link",
      uri: "file:///doc.md",
      name: "doc.md",
      mimeType: "text/markdown",
      title: "Doc",
      description: "Notes",
      size: 0,
    },],);
  });

  test("rejects missing or oversized uri and name", () => {
    for (
      const bad of [
        { type: "resource_link", name: "a", },
        { type: "resource_link", uri: "file:///a", },
        { type: "resource_link", uri: "", name: "a", },
        { type: "resource_link", uri: "file:///a", name: "", },
        { type: "resource_link", uri: "x".repeat(MAX_URI_CHARS + 1,), name: "a", },
        { type: "resource_link", uri: "file:///a", name: "x".repeat(MAX_FIELD_CHARS + 1,), },
      ]
    ) {
      expectPromptError([bad,], "invalid resource_link content block",);
    }
  });

  test("rejects negative, fractional or non-numeric size", () => {
    for (const size of [-1, 1.5, "10", NaN, null,]) {
      expectPromptError(
        [{ type: "resource_link", uri: "file:///a", name: "a", size, },],
        "invalid resource_link size",
      );
    }
  });

  test("drops oversized optional metadata instead of shipping it", () => {
    expect(normalizePromptInput([{
      type: "resource_link",
      uri: "file:///a",
      name: "a",
      title: "x".repeat(MAX_FIELD_CHARS + 1,),
      description: "y".repeat(2_049,),
      mimeType: "z".repeat(MAX_FIELD_CHARS + 1,),
    },],),).toEqual([{ type: "resource_link", uri: "file:///a", name: "a", },],);
  });
});

describe("normalizePromptInput — unsupported block types", () => {
  test("rejects unknown or missing type with a fixed message", () => {
    expectPromptError([{ type: "audio", data: BASE64_DATA, },], "unsupported prompt content block type",);
    expectPromptError([{ text: "hi", },], "unsupported prompt content block type",);
    expectPromptError([[],], "unsupported prompt content block type",);
  });
});

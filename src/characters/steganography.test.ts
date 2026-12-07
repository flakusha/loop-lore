/**
 * Unit tests for PNG steganography character-card reader.
 */

import { describe, expect, test, } from "bun:test";
import { deflateSync, } from "node:zlib";
import { extractCharacterDataFromPng, getMinimalPng, insertCharacterDataIntoPng, } from "./steganography";

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10,],);

/**
 * @param _type
 * @param _data
 */
function crc(_type: string, _data: Buffer,): Buffer {
  return Buffer.alloc(4,);
}

/**
 * @param type
 * @param data
 */
function pngChunk(type: string, data: Buffer,): Buffer {
  const len = Buffer.alloc(4,);
  len.writeUInt32BE(data.length, 0,);
  const typeBuf = Buffer.from(type, "ascii",);
  return Buffer.concat([len, typeBuf, data, crc(type, data,),],);
}

/**
 * @param type
 * @param keyword
 * @param text
 */
function pngWithTextChunk(type: string, keyword: string, text: string,): Buffer {
  const keyBuf = Buffer.from(keyword, "latin1",);
  const nullByte = Buffer.from([0,],);
  let chunkData: Buffer;

  if (type === "tEXt") {
    chunkData = Buffer.from(keyword + "\u{0}" + text, "latin1",);
  } else if (type === "zTXt") {
    const compressed = deflateSync(Buffer.from(text, "utf8",),);
    chunkData = Buffer.concat([keyBuf, nullByte, Buffer.from([0,],), compressed,],);
  } else {
    // iTXt: keyword \u0000 method(0) flag(0) lang \u0000 translated \u0000 text
    chunkData = Buffer.concat([
      keyBuf,
      nullByte,
      Buffer.from([0, 0,],),
      Buffer.from("en", "latin1",),
      nullByte,
      nullByte,
      Buffer.from(text, "utf8",),
    ],);
  }

  return Buffer.concat([PNG_SIG, pngChunk(type, chunkData,),],);
}

/**
 * @param name
 * @param spec
 */
function makeV2Card(name: string, spec = "chara_card_v2",): unknown {
  return {
    spec,
    data: {
      name,
      description: `Test ${name}`,
      personality: "friendly",
      scenario: "",
      first_mes: "Hello!",
      mes_example: "",
      creator_notes: "",
      system_prompt: "",
      post_history_instructions: "",
      alternate_greetings: [],
      character_version: "1.0",
      creator: "Tester",
      tags: [],
      extensions: {},
    },
  };
}

describe("extractCharacterDataFromPng", () => {
  test("returns null for non-PNG buffer", () => {
    const buf = Buffer.from("not a png", "ascii",);
    expect(extractCharacterDataFromPng(buf,),).toBeNull();
  });

  test("returns null for buffer shorter than PNG signature", () => {
    const buf = Buffer.alloc(4,);
    expect(extractCharacterDataFromPng(buf,),).toBeNull();
  });

  test("extracts base64-encoded JSON from tEXt chunk", () => {
    const card = makeV2Card("Alaric",);
    const b64 = Buffer.from(JSON.stringify(card,), "utf8",).toString("base64",);
    const png = pngWithTextChunk("tEXt", "chara", b64,);
    const result = extractCharacterDataFromPng(png,);
    expect(result,).not.toBeNull();
    expect(result!.spec,).toBe("chara_card_v2",);
    expect((result!.data as { name: string }).name,).toBe("Alaric",);
  });

  test("extracts raw JSON from tEXt chunk (non-base64 fallback)", () => {
    const card = makeV2Card("Bella",);
    const raw = JSON.stringify(card,);
    const png = pngWithTextChunk("tEXt", "chara", raw,);
    const result = extractCharacterDataFromPng(png,);
    expect(result,).not.toBeNull();
    expect((result!.data as { name: string }).name,).toBe("Bella",);
  });

  test("extracts data from zTXt chunk (deflate-compressed text)", () => {
    const card = makeV2Card("Celeste",);
    const raw = JSON.stringify(card,);
    const keyBuf = Buffer.from("chara", "latin1",);
    const nullByte = Buffer.from([0,],);
    const compressed = deflateSync(Buffer.from(raw, "latin1",),);
    const chunkData = Buffer.concat([keyBuf, nullByte, Buffer.from([0,],), compressed,],);
    const png = Buffer.concat([PNG_SIG, pngChunk("zTXt", chunkData,),],);
    const result = extractCharacterDataFromPng(png,);
    expect(result,).not.toBeNull();
    expect((result!.data as { name: string }).name,).toBe("Celeste",);
  });

  test("extracts data from uncompressed iTXt chunk", () => {
    const card = makeV2Card("Dorian",);
    const raw = JSON.stringify(card,);
    const png = pngWithTextChunk("iTXt", "chara", raw,);
    const result = extractCharacterDataFromPng(png,);
    expect(result,).not.toBeNull();
    expect(result!.spec,).toBe("chara_card_v2",);
    expect((result!.data as { name: string }).name,).toBe("Dorian",);
  });

  test("extracts data from a spec-compliant compressed iTXt chunk", () => {
    // iTXt: keyword \0 method(0) flag(1) lang \0 translated \0 zlib text
    const card = makeV2Card("Edda",);
    const raw = JSON.stringify(card,);
    const chunkData = Buffer.concat([
      Buffer.from("chara", "latin1",),
      Buffer.from([0, 0, 1,],),
      Buffer.from("en", "latin1",),
      Buffer.from([0,],),
      Buffer.from("chara", "latin1",),
      Buffer.from([0,],),
      deflateSync(Buffer.from(raw, "utf8",),),
    ],);

    const png = Buffer.concat([PNG_SIG, pngChunk("iTXt", chunkData,),],);
    const result = extractCharacterDataFromPng(png,);
    expect(result,).not.toBeNull();
    expect((result!.data as { name: string }).name,).toBe("Edda",);
  });

  test("refuses a compressed chunk past the inflate cap without full inflation", () => {
    // ~40 MiB of zeros deflates to a tiny stream but inflates past the cap.
    const compressed = deflateSync(Buffer.alloc(40 * 1024 * 1024,),);
    // Some runtimes emit raw deflate; normalize to a zlib stream so the
    // chunk is spec-valid (method byte 0 = zlib) either way. The cap error
    // fires during inflation, before any trailing checksum matters.
    const zlibStream = compressed[0] === 0x78
      ? compressed
      : Buffer.concat([Buffer.from([0x78, 0x9c,],), compressed,],);

    const chunkData = Buffer.concat([
      Buffer.from("chara", "latin1",),
      Buffer.from([0,],), // keyword terminator
      Buffer.from([0,],), // compression method 0 (zlib)
      zlibStream,
    ],);

    const png = Buffer.concat([PNG_SIG, pngChunk("zTXt", chunkData,),],);
    expect(() => extractCharacterDataFromPng(png,))
      .toThrow(/inflate limit/,);
  });

  test("handles zTXt with deflate garbage gracefully", () => {
    const keyBuf = Buffer.from("chara", "latin1",);
    const nullByte = Buffer.from([0,],);
    const chunkData = Buffer.concat([keyBuf, nullByte, Buffer.from([0,],), Buffer.from([0xFF, 0xFF, 0xFF,],),],);
    const png = Buffer.concat([PNG_SIG, pngChunk("zTXt", chunkData,),],);
    expect(extractCharacterDataFromPng(png,),).toBeNull();
  });

  test("skips non-text chunks (IHDR, IDAT, PLTE)", () => {
    const png = Buffer.concat([
      PNG_SIG,
      pngChunk("IHDR", Buffer.alloc(13,),),
      pngChunk("IDAT", Buffer.alloc(4,),),
      pngChunk("PLTE", Buffer.alloc(3,),),
    ],);

    expect(extractCharacterDataFromPng(png,),).toBeNull();
  });

  test("handles chunk truncated mid-data", () => {
    const png = Buffer.concat([
      PNG_SIG,
      pngChunk("tEXt", Buffer.from("chara\u{0}partial", "latin1",),),
      Buffer.from([0, 0, 0, 3, 0x74, 0x45,],), // truncated next chunk
    ],);

    const result = extractCharacterDataFromPng(png,);
    expect(result,).toBeNull();
  });

  test("extracts V2 card with data at root (no spec)", () => {
    const datum = { name: "Elara", description: "elf", };
    const raw = JSON.stringify(datum,);
    const png = pngWithTextChunk("tEXt", "chara", raw,);
    const result = extractCharacterDataFromPng(png,);
    expect(result,).not.toBeNull();
    expect(result!.spec,).toBeUndefined();
    expect((result!.data as { name: string }).name,).toBe("Elara",);
  });

  test("base64 decode failure uses raw text fallback", () => {
    const card = makeV2Card("Fenrir",);
    const raw = JSON.stringify(card,);
    // "zzzz" is not valid base64, but raw JSON is used directly
    const png = pngWithTextChunk("tEXt", "chara", raw,);
    const result = extractCharacterDataFromPng(png,);
    expect(result,).not.toBeNull();
    expect((result!.data as { name: string }).name,).toBe("Fenrir",);
  });

  test("returns null when text is not valid JSON", () => {
    const png = pngWithTextChunk("tEXt", "chara", "gibberish{notjson",);
    expect(extractCharacterDataFromPng(png,),).toBeNull();
  });
});

describe("insertCharacterDataIntoPng round-trip", () => {
  const testData: Record<string, unknown> = {
    name: "RoundTrip",
    description: "A round-trip test character",
    personality: "Friendly",
    scenario: "Testing",
    first_mes: "Hello!",
    mes_example: "",
    system_prompt: "",
    creator_notes: "",
    creator: "Tester",
    character_version: "1.0",
    alternate_greetings: [],
    tags: ["test",],
  };

  test("writes and extracts V2 card from minimal PNG", () => {
    const png = insertCharacterDataIntoPng(getMinimalPng(), testData,);
    const result = extractCharacterDataFromPng(png,);
    expect(result,).not.toBeNull();
    expect(result!.spec,).toBe("chara_card_v2",);
    expect((result!.data as { name: string }).name,).toBe("RoundTrip",);
  });

  test("V2 is returned even when both V2+V3 chunks are present", () => {
    const png = insertCharacterDataIntoPng(getMinimalPng(), testData,);
    const result = extractCharacterDataFromPng(png,);
    expect(result,).not.toBeNull();
    // V3 uses the ccv3 chunk; extract returns V2 first (chara chunk)
    // but the V3 chunk is also present in the PNG
    expect(result!.spec,).toBe("chara_card_v2",);
  });

  test("preserves all character data fields through round-trip", () => {
    const png = insertCharacterDataIntoPng(getMinimalPng(), testData,);
    const result = extractCharacterDataFromPng(png,);
    expect(result,).not.toBeNull();
    const d = result!.data;
    expect(d.name,).toBe("RoundTrip",);
    expect(d.description,).toBe("A round-trip test character",);
    expect(d.personality,).toBe("Friendly",);
    expect(d.creator,).toBe("Tester",);
    expect(d.character_version,).toBe("1.0",);
    expect(d.alternate_greetings,).toEqual([],);
    expect(d.tags,).toEqual(["test",],);
  });

  test("produces valid PNG (correct signature)", () => {
    const png = insertCharacterDataIntoPng(getMinimalPng(), testData,);
    expect(png.subarray(0, 4,).toString("hex",),).toBe("89504e47",);
  });

  test("throws for non-PNG input", () => {
    expect(() => insertCharacterDataIntoPng(Buffer.from("not a png",), testData,)).toThrow("Invalid PNG",);
  });

  test("getMinimalPng returns valid PNG signature", () => {
    const png = getMinimalPng();
    expect(png.length,).toBeGreaterThan(8,);
    expect(png[0],).toBe(0x89,);
    expect(png[1],).toBe(0x50,); // P
    expect(png[2],).toBe(0x4E,); // N
    expect(png[3],).toBe(0x47,); // G
  });
});

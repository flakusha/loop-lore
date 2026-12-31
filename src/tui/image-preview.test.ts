// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure kitty graphics-protocol encoder: header/chunking/format coverage.
 * No TTY involved — strings in and out only.
 */
import { describe, expect, it, test, } from "bun:test";
import {
  deleteAllGraphics,
  deleteAllItermImages,
  encodeItermImage,
  encodeKittyImage,
  imageCellBox,
  ITERM_CHUNK_LIMIT,
  KITTY_CHUNK_LIMIT,
  previewForProtocol,
} from "./image-preview";

import { encodeSixelNow, Image, } from "./pi";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Pure kitty graphics-protocol encoder: header/chunking/format coverage.
 * No TTY involved — strings in and out only.
 */

/** The PNG magic header, enough to make a non-empty payload recognizable. */
const PNG_MAGIC = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,);

describe("encodeKittyImage", () => {
  it("emits a single f=100 escape for small PNG payloads", () => {
    const lines = encodeKittyImage(PNG_MAGIC,);
    expect(lines,).toHaveLength(1,);
    expect(lines[0],).toMatch(/^\x1b_Gf=100,m=0;[A-Za-z0-9+/=]+\x1b\\$/,);
    expect(lines[0],).toContain(Buffer.from(PNG_MAGIC,).toString("base64",),);
  });

  it("honours the quiet flag and format 32 dimensions in the header", () => {
    const lines = encodeKittyImage(Uint8Array.of(1, 2, 3,), { format: 32, width: 4, height: 6, quiet: 2, },);
    expect(lines,).toHaveLength(1,);
    expect(lines[0]!.startsWith("\x1b_Gf=32,s=4,v=6,q=2,m=0;",),).toBe(true,);
  });

  it("chunks payloads so each escape stays within the 4096-byte limit", () => {
    const bytes = new Uint8Array(16_000,).fill(0x61,);
    const lines = encodeKittyImage(bytes,);
    expect(lines.length,).toBeGreaterThan(1,);

    lines.forEach((line, index,) => {
      const payload = line.slice(line.indexOf(";",) + 1, -2,);
      expect(payload.length,).toBeLessThanOrEqual(KITTY_CHUNK_LIMIT,);
      const more = index < lines.length - 1;
      expect(line,).toContain(`m=${more ? 1 : 0};`,);
    },);

    const joined = lines.map((line,) => line.slice(line.indexOf(";",) + 1, -2,)).join("",);
    expect(joined,).toBe(Buffer.from(bytes,).toString("base64",),);
  });

  it("only the first escape carries the transmission header", () => {
    const lines = encodeKittyImage(new Uint8Array(10_000,).fill(0x62,),);
    expect(lines[0],).toContain("f=100,",);
    expect(lines[1]!.startsWith("\x1b_Gm=1;",),).toBe(true,);
    expect(lines.at(-1,)!.startsWith("\x1b_Gm=0;",),).toBe(true,);
  });

  it("throws on empty payloads and on format 32 without dimensions", () => {
    expect(() => encodeKittyImage(new Uint8Array(0,),)).toThrow("empty",);
    expect(() => encodeKittyImage(PNG_MAGIC, { format: 32, },))
      .toThrow("width and height",);

    expect(() => encodeKittyImage(PNG_MAGIC, { format: 32, width: 0, height: 4, },))
      .toThrow("width and height",);
  });
});

describe("encodeItermImage", () => {
  it("emits a single BEL-terminated OSC 1337 File escape for small PNG payloads", () => {
    const lines = encodeItermImage(PNG_MAGIC,);
    expect(lines,).toHaveLength(1,);
    expect(lines[0],)
      .toMatch(/^\x1b]1337;File=inline=1;size=8:[A-Za-z0-9+/=]+\x07$/,);

    expect(lines[0],).toContain(Buffer.from(PNG_MAGIC,).toString("base64",),);
  });

  it("carries the total byte count in the size header", () => {
    const bytes = Uint8Array.of(1, 2, 3,);
    const lines = encodeItermImage(bytes,);
    expect(lines[0],).toContain(`size=${bytes.length}:`,);
  });

  it("chunks payloads so each escape stays within the 4096-byte limit", () => {
    const bytes = new Uint8Array(16_000,).fill(0x61,);
    const lines = encodeItermImage(bytes,);
    expect(lines.length,).toBeGreaterThan(1,);

    lines.forEach((line,) => {
      const payload = line.replace(/^\x1b]1337;(File=[^:]*:)?/, "",).slice(0, -1,);
      expect(payload.length,).toBeLessThanOrEqual(ITERM_CHUNK_LIMIT,);
    },);

    const joined = lines
      .map((line,) => line.replace(/^\x1b]1337;(File=[^:]*:)?/, "",).slice(0, -1,))
      .join("",);

    expect(joined,).toBe(Buffer.from(bytes,).toString("base64",),);
  });

  it("only the first escape carries the File header", () => {
    const lines = encodeItermImage(new Uint8Array(10_000,).fill(0x62,),);
    expect(lines[0],).toContain("File=inline=1;",);
    expect(lines[1]!.startsWith("\x1b]1337;",),).toBe(true,);
    expect(lines[1]!,).not.toContain("File=",);
    expect(lines.at(-1,)!.endsWith("\x07",),).toBe(true,);
  });

  it("throws on empty payloads", () => {
    expect(() => encodeItermImage(new Uint8Array(0,),)).toThrow("empty",);
  });
});

describe("deleteAllGraphics", () => {
  it("returns the kitty delete-all APC escape", () => {
    expect(deleteAllGraphics(),).toBe("\x1b_Ga=d,A=1\x1b\\",);
  });

  describe("deleteAllItermImages", () => {
    test("emits the OSC 1337 delete-all escape", () => {
      expect(deleteAllItermImages(),).toBe("\x1b]1337;File=inline=1;delete=1\x07",);
    });
  });
});

describe("previewForProtocol", () => {
  it("encodes kitty previews as quiet f=100 transmissions", () => {
    const lines = previewForProtocol("kitty", PNG_MAGIC,);
    expect(lines,).not.toBeNull();
    expect(lines![0],).toContain("f=100,",);
    expect(lines![0],).toContain("q=2,",);
  });

  it("encodes iterm2 previews as OSC 1337 File transmissions", () => {
    expect(previewForProtocol("iterm2", PNG_MAGIC,),).toEqual(
      encodeItermImage(PNG_MAGIC,),
    );
  });

  it("encodes sixel previews via the pi-tui encoder for PNG payloads with IHDR dimensions", () => {
    expect(typeof Image,).toBe("function",);
    expect(typeof encodeSixelNow,).toBe("function",);
    const png = Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      ),
    );

    const lines = previewForProtocol("sixel", png,);
    expect(lines,).not.toBeNull();
    expect(lines![0]!.startsWith("\x1bP",),).toBe(true,);
    expect(lines![0],).toContain("q",);
  });

  it("returns null for unsupported protocols so callers fall back to text", () => {
    for (const protocol of ["none", "sixel",] as const) {
      expect(previewForProtocol(protocol, PNG_MAGIC,),).toBeNull();
    }
  });
});

describe("imageCellBox", () => {
  it("rounds the pixel box up to covering cells", () => {
    expect(imageCellBox(80, 40, 10, 20,),).toEqual({ columns: 8, rows: 2, },);
    expect(imageCellBox(81, 41, 10, 20,),).toEqual({ columns: 9, rows: 3, },);
    expect(imageCellBox(1, 1, 100, 100,),).toEqual({ columns: 1, rows: 1, },);
  });

  it("throws on non-positive or non-finite dimensions", () => {
    expect(() => imageCellBox(0, 10, 10, 10,)).toThrow();
    expect(() => imageCellBox(10, 10, 0, 10,)).toThrow();
    expect(() => imageCellBox(Number.NaN, 10, 10, 10,)).toThrow();
  });
});

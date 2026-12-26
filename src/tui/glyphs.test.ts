// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Glyph set resolution and per-glyph fallback: env override parsing,
 * nerd → utf8 → ascii degradation, and renderability guarantees.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import {
  detectGlyphSet,
  glyph,
  GLYPH_SET_ENV,
  type GlyphKey,
  type GlyphSetName,
  parseGlyphSet,
  resolveGlyph,
} from "./glyphs";

const KEYS: GlyphKey[] = [
  "topLeft",
  "topRight",
  "bottomLeft",
  "bottomRight",
  "horizontal",
  "vertical",
  "arrowLeft",
  "arrowRight",
  "pointer",
  "bullet",
  "warning",
  "success",
  "failure",
  "separator",
];

describe("glyph set detection", () => {
  it("defaults to utf8 when no override is set or known", () => {
    expect(detectGlyphSet({},),).toBe("utf8",);
    expect(detectGlyphSet({ [GLYPH_SET_ENV]: "  ", },),).toBe("utf8",);
    expect(detectGlyphSet({ [GLYPH_SET_ENV]: "bogus", },),).toBe("utf8",);
  });

  it("parses explicit overrides and aliases", () => {
    expect(parseGlyphSet("nerd-font",),).toBe("nerd",);
    expect(parseGlyphSet("UTF-8",),).toBe("utf8",);
    expect(parseGlyphSet("plain",),).toBe("ascii",);
    expect(detectGlyphSet({ [GLYPH_SET_ENV]: "nerd", },),).toBe("nerd",);
  });
});

describe("glyph resolution", () => {
  it("resolves nerd icons and falls back per glyph to utf8 for missing keys", () => {
    expect(resolveGlyph("nerd", "success",),).toBe("\uF00C",);
    expect(resolveGlyph("nerd", "warning",),).toBe("\uF071",);
    expect(resolveGlyph("nerd", "topLeft",),).toBe("┌",);
    expect(resolveGlyph("nerd", "vertical",),).toBe("│",);
  });

  it("degrades every glyph to printable ASCII when ascii is selected", () => {
    for (const key of KEYS) {
      const value = resolveGlyph("ascii", key,);
      expect(value.length,).toBeGreaterThan(0,);
      expect(/^[\x20-\x7E]+$/.test(value,),).toBe(true,);
    }

    expect(resolveGlyph("ascii", "topLeft",),).toBe("+",);
    expect(resolveGlyph("ascii", "arrowLeft",),).toBe("<-",);
  });

  it("never returns undefined, replacement chars or lone surrogates", () => {
    const sets: GlyphSetName[] = ["nerd", "utf8", "ascii",];
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    for (const set of sets) {
      for (const key of KEYS) {
        const value = resolveGlyph(set, key,);
        expect(typeof value,).toBe("string",);
        expect(value.length,).toBeGreaterThan(0,);
        expect(value.includes("\uFFFD",),).toBe(false,);
        expect(loneSurrogate.test(value,),).toBe(false,);
      }
    }
  });
});

describe("active glyph selection", () => {
  const saved = process.env[GLYPH_SET_ENV];

  afterEach(() => {
    if (saved === undefined) { delete process.env[GLYPH_SET_ENV]; }
    else { process.env[GLYPH_SET_ENV] = saved; }
  },);

  it("follows the process env override at call time", () => {
    delete process.env[GLYPH_SET_ENV];
    expect(glyph("success",),).toBe("✔",);
    process.env[GLYPH_SET_ENV] = "nerd";
    expect(glyph("success",),).toBe("\uF00C",);
    process.env[GLYPH_SET_ENV] = "ascii";
    expect(glyph("warning",),).toBe("!",);
  });
});

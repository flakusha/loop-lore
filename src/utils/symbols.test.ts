// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Symbol mode resolution, TTY/NO_COLOR gating, and per-glyph tier fallback.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import {
  configureSymbols,
  resolveSymbolMode,
  resolveSymbolTier,
  SYMBOL_MODE_ENV,
  SYMBOL_NAMES,
  symbolFor,
  symbolTable,
} from "./symbols";

const UTF_EXACT = {
  runOk: "✔",
  runFail: "✘",
  cursor: "▸",
  checkboxOn: "[x]",
  checkboxOff: "[ ]",
  separator: "·",
  bullet: "•",
  ellipsis: "…",
  warning: "⚠",
  arrowLeft: "←",
  arrowRight: "→",
  boxTopLeft: "┌",
  boxTopRight: "┐",
  boxBottomLeft: "└",
  boxBottomRight: "┘",
  boxHorizontal: "─",
  boxVertical: "│",
} as const;

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

afterEach(() => {
  configureSymbols(undefined,);
},);

describe("symbol mode resolution", () => {
  it("defaults to auto without env or config", () => {
    expect(resolveSymbolMode({ env: {}, },),).toBe("auto",);
  });

  it("prefers env over config and config over auto", () => {
    expect(resolveSymbolMode({ env: {}, configMode: "never", },),).toBe("never",);
    expect(resolveSymbolMode({ env: {}, configMode: "always", },),).toBe("always",);
    expect(resolveSymbolMode({ env: { [SYMBOL_MODE_ENV]: "always", }, configMode: "never", },),).toBe("always",);
    expect(resolveSymbolMode({ env: { [SYMBOL_MODE_ENV]: "never", }, configMode: "always", },),).toBe("never",);
    expect(resolveSymbolMode({ env: { [SYMBOL_MODE_ENV]: "auto", }, configMode: "never", },),).toBe("auto",);
  });

  it("reads the mode configured at boot", () => {
    configureSymbols("never",);
    expect(resolveSymbolMode({ env: {}, },),).toBe("never",);
    expect(resolveSymbolMode({ env: { [SYMBOL_MODE_ENV]: "always", }, },),).toBe("always",);
    configureSymbols("always",);
    expect(resolveSymbolMode({ env: {}, },),).toBe("always",);
    expect(resolveSymbolMode({ env: {}, configMode: "never", },),).toBe("never",);
  });

  it("ignores unknown env values", () => {
    expect(resolveSymbolMode({ env: { [SYMBOL_MODE_ENV]: "bogus", }, configMode: "never", },),).toBe("never",);
    expect(resolveSymbolMode({ env: { [SYMBOL_MODE_ENV]: "  ", }, },),).toBe("auto",);
  });
});

describe("symbol tier resolution", () => {
  it("keeps non-TTY output on the utf tier regardless of override", () => {
    expect(resolveSymbolTier({ env: {}, isTTY: false, },),).toBe("utf",);
    expect(resolveSymbolTier({ env: { [SYMBOL_MODE_ENV]: "always", }, isTTY: false, },),).toBe("utf",);
    expect(resolveSymbolTier({ env: { [SYMBOL_MODE_ENV]: "nerd", }, isTTY: false, },),).toBe("utf",);
    expect(resolveSymbolTier({ env: { [SYMBOL_MODE_ENV]: "ascii", }, isTTY: false, },),).toBe("utf",);
  });

  it("auto picks nerd only on a TTY with NO_COLOR unset", () => {
    expect(resolveSymbolTier({ env: {}, isTTY: true, },),).toBe("nerd",);
    expect(resolveSymbolTier({ env: { NO_COLOR: "1", }, isTTY: true, },),).toBe("utf",);
    expect(resolveSymbolTier({ env: {}, configMode: "auto", isTTY: true, },),).toBe("nerd",);
    expect(resolveSymbolTier({ env: { NO_COLOR: "1", }, configMode: "auto", isTTY: true, },),).toBe("utf",);
  });

  it("honors always/never config and env on a TTY", () => {
    expect(resolveSymbolTier({ env: {}, configMode: "always", isTTY: true, },),).toBe("nerd",);
    expect(resolveSymbolTier({ env: {}, configMode: "never", isTTY: true, },),).toBe("utf",);
    expect(resolveSymbolTier({ env: { [SYMBOL_MODE_ENV]: "always", }, configMode: "never", isTTY: true, },),).toBe(
      "nerd",
    );

    expect(resolveSymbolTier({ env: { [SYMBOL_MODE_ENV]: "never", }, configMode: "always", isTTY: true, },),).toBe(
      "utf",
    );

    expect(resolveSymbolTier({ env: { [SYMBOL_MODE_ENV]: "never", NO_COLOR: "1", }, isTTY: true, },),).toBe("utf",);
    expect(resolveSymbolTier({ env: { [SYMBOL_MODE_ENV]: "  ALWAYS ", }, isTTY: true, },),).toBe("nerd",);
  });

  it("accepts explicit ascii/utf/nerd tier pins from the env", () => {
    expect(resolveSymbolTier({ env: { [SYMBOL_MODE_ENV]: "ascii", }, isTTY: true, },),).toBe("ascii",);
    expect(resolveSymbolTier({ env: { [SYMBOL_MODE_ENV]: "plain", }, isTTY: true, },),).toBe("ascii",);
    expect(resolveSymbolTier({ env: { [SYMBOL_MODE_ENV]: "utf8", }, isTTY: true, },),).toBe("utf",);
    expect(resolveSymbolTier({ env: { [SYMBOL_MODE_ENV]: "nerd", }, isTTY: true, },),).toBe("nerd",);
  });
});

describe("symbol tables and fallback", () => {
  it("keeps the utf tier byte-identical to the existing TUI glyphs", () => {
    for (const name of SYMBOL_NAMES) {
      expect(symbolFor(name, "utf",),).toBe(UTF_EXACT[name],);
    }
  });

  it("uses nerd PUA icons where defined and falls back per glyph", () => {
    expect(symbolFor("runOk", "nerd",),).toBe("\uf00c",);
    expect(symbolFor("runFail", "nerd",),).toBe("\uf00d",);
    expect(symbolFor("cursor", "nerd",),).toBe("\uf054",);
    expect(symbolFor("checkboxOn", "nerd",),).toBe("\uf14a",);
    expect(symbolFor("checkboxOff", "nerd",),).toBe("\uf096",);
    expect(symbolFor("boxHorizontal", "nerd",),).toBe("─",);
    expect(symbolFor("boxVertical", "nerd",),).toBe("│",);
    expect(symbolFor("separator", "nerd",),).toBe("·",);
    expect(symbolFor("ellipsis", "nerd",),).toBe("…",);
    expect(Object.keys(symbolTable("nerd",),).sort(),).toEqual(
      ["arrowLeft", "arrowRight", "bullet", "checkboxOff", "checkboxOn", "cursor", "runFail", "runOk", "warning",]
        .sort(),
    );
  });

  it("degrades every glyph to printable ASCII when ascii is selected", () => {
    for (const name of SYMBOL_NAMES) {
      const value = symbolFor(name, "ascii",);
      expect(value.length,).toBeGreaterThan(0,);
      expect(value,).toMatch(/^[\x20-\x7E]+$/,);
    }

    expect(symbolFor("runOk", "ascii",),).toBe("+",);
    expect(symbolFor("runFail", "ascii",),).toBe("x",);
    expect(symbolFor("boxTopLeft", "ascii",),).toBe("+",);
    expect(symbolFor("boxHorizontal", "ascii",),).toBe("-",);
    expect(symbolFor("boxVertical", "ascii",),).toBe("|",);
    expect(symbolFor("ellipsis", "ascii",),).toBe("...",);
  });

  it("never returns empty, replacement chars or lone surrogates", () => {
    for (const tier of ["nerd", "utf", "ascii",] as const) {
      for (const name of SYMBOL_NAMES) {
        const value = symbolFor(name, tier,);
        expect(value.length,).toBeGreaterThan(0,);
        expect(value.includes("\uFFFD",),).toBe(false,);
        expect(LONE_SURROGATE.test(value,),).toBe(false,);
      }
    }
  });
});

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
  symbol,
  SYMBOL_MODE_ENV,
  SYMBOL_NAMES,
  symbolFor,
  type SymbolName,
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
  it("pins non-TTY output to utf for UTF-8 locales unless an explicit tier wins", () => {
    const utfEnv = { LANG: "en_US.UTF-8", };
    expect(resolveSymbolTier({ env: utfEnv, isTTY: false, },),).toBe("utf",);
    expect(resolveSymbolTier({ env: { ...utfEnv, [SYMBOL_MODE_ENV]: "always", }, isTTY: false, },),).toBe("utf",);
    expect(resolveSymbolTier({ env: { ...utfEnv, [SYMBOL_MODE_ENV]: "nerd", }, isTTY: false, },),).toBe("nerd",);
    expect(resolveSymbolTier({ env: { ...utfEnv, [SYMBOL_MODE_ENV]: "utf", }, isTTY: false, },),).toBe("utf",);
    expect(resolveSymbolTier({ env: { ...utfEnv, [SYMBOL_MODE_ENV]: "ascii", }, isTTY: false, },),).toBe("ascii",);
  });

  it("falls back to ascii for non-TTY output without a UTF-8 locale", () => {
    for (const env of [{}, { LANG: "C", }, { LANG: "POSIX", }, { LANG: "en_US.ISO-8859-1", },]) {
      expect(resolveSymbolTier({ env, isTTY: false, },),).toBe("ascii",);
    }
  });

  it("honors locale precedence and case-insensitive UTF-8 markers", () => {
    expect(resolveSymbolTier({ env: { LANG: "en_US.UTF-8", }, isTTY: false, },),).toBe("utf",);
    expect(resolveSymbolTier({ env: { LANG: "en_US.utf8", }, isTTY: false, },),).toBe("utf",);
    expect(resolveSymbolTier({ env: { LC_CTYPE: "en_US.UTF-8", }, isTTY: false, },),).toBe("utf",);
    expect(resolveSymbolTier({ env: { LC_ALL: "C.UTF-8", }, isTTY: false, },),).toBe("utf",);
    expect(resolveSymbolTier({ env: { LC_ALL: "C", LANG: "en_US.UTF-8", }, isTTY: false, },),).toBe("ascii",);
    expect(resolveSymbolTier({ env: { LC_CTYPE: "POSIX", LANG: "en_US.UTF-8", }, isTTY: false, },),).toBe("ascii",);
    expect(resolveSymbolTier({ env: { LC_ALL: "en_US.UTF-8", LC_CTYPE: "C", }, isTTY: false, },),).toBe("utf",);
    expect(resolveSymbolTier({ env: { LANG: "C", [SYMBOL_MODE_ENV]: "nerd", }, isTTY: false, },),).toBe("nerd",);
  });

  it("keeps non-TTY auto output locale-gated even with config always/never", () => {
    expect(resolveSymbolTier({ env: { LANG: "C", }, configMode: "always", isTTY: false, },),).toBe("ascii",);
    expect(resolveSymbolTier({ env: {}, configMode: "never", isTTY: false, },),).toBe("ascii",);
    expect(resolveSymbolTier({ env: { LANG: "en_US.UTF-8", }, configMode: "always", isTTY: false, },),).toBe("utf",);
    expect(resolveSymbolTier({ env: { LANG: "en_US.UTF-8", }, configMode: "never", isTTY: false, },),).toBe("utf",);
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

describe("symbol", () => {
  const originalTier = process.env[SYMBOL_MODE_ENV];

  function withEnvTier(tier: string, run: () => void,): void {
    process.env[SYMBOL_MODE_ENV] = tier;
    try {
      run();
    } finally {
      if (originalTier === undefined) { delete process.env[SYMBOL_MODE_ENV]; }
      else {
        process.env[SYMBOL_MODE_ENV] = originalTier;
      }
    }
  }

  it("resolves the nerd tier glyph from the runtime env pin", () => {
    withEnvTier("nerd", () => {
      expect(symbol("runOk",),).toBe("\uf00c",);
      expect(symbol("runFail",),).toBe("\uf00d",);
    },);
  });

  it("falls back per glyph to the utf table when nerd lacks the glyph", () => {
    withEnvTier("nerd", () => {
      expect(symbol("boxHorizontal",),).toBe("─",);
      expect(symbol("separator",),).toBe("·",);
    },);
  });

  it("resolves utf glyphs for the utf tier", () => {
    withEnvTier("utf", () => {
      expect(symbol("runOk",),).toBe("✔",);
      expect(symbol("ellipsis",),).toBe("…",);
    },);
  });

  it("resolves plain ascii glyphs for the ascii tier", () => {
    withEnvTier("ascii", () => {
      expect(symbol("runOk",),).toBe("+",);
      expect(symbol("arrowLeft",),).toBe("<-",);
    },);
  });

  it("returns an empty string for an unknown symbol name", () => {
    withEnvTier("ascii", () => {
      expect(symbol("nope" as SymbolName,),).toBe("",);
    },);
  });
});

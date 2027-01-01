// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * S4 width hard gate: every Nerd Font PUA glyph we emit must measure exactly
 * one cell through pi-tui's width engine. A pi-tui/Bun bump that changes PUA
 * widths fails here loudly; drop the glyph from the nerd tier instead of
 * adding a width-correction shim.
 */
import { describe, expect, it, } from "bun:test";
import { SYMBOL_NAMES, symbolFor, symbolTable, } from "../utils/symbols";
import { truncateToWidth, visibleWidth, } from "./pi";

function isPrivateUse(cp: number,): boolean {
  return (cp >= 0xe000 && cp <= 0xf8ff) || (cp >= 0xf0000 && cp <= 0xffffd) || (cp >= 0x100000 && cp <= 0x10fffd);
}

function hex(cp: number,): string {
  return `U+${cp.toString(16,).toUpperCase().padStart(4, "0",)}`;
}

describe("S4 nerd glyph width gate", () => {
  it("measures every chosen nerd-tier PUA codepoint as exactly one cell", () => {
    const nerd = symbolTable("nerd",);
    const checked: string[] = [];
    for (const [name, glyph,] of Object.entries(nerd,)) {
      expect(glyph, `${name} must not be empty`,).toBeTruthy();
      expect(
        [...glyph!,].every((ch,) => isPrivateUse(ch.codePointAt(0,)!,)),
        `${name} nerd glyph must be a PUA codepoint`,
      ).toBe(true,);

      for (const ch of glyph!) {
        const cp = ch.codePointAt(0,)!;
        checked.push(`${name}:${hex(cp,)}`,);
        const message = `S4 width gate changed: pi-tui visibleWidth(${
          hex(cp,)
        }) for nerd symbol "${name}" is not 1 cell — regenerate or drop this glyph, do not add a width shim`;

        expect(visibleWidth(ch,), message,).toBe(1,);
        expect(truncateToWidth(ch, 1,), message,).toBe(ch,);
      }
    }

    expect(checked,).toEqual([
      "runOk:U+F00C",
      "runFail:U+F00D",
      "cursor:U+F054",
      "checkboxOn:U+F14A",
      "checkboxOff:U+F096",
      "bullet:U+F111",
      "warning:U+F12A",
      "arrowLeft:U+F060",
      "arrowRight:U+F061",
    ],);
  });

  it("resolves every nerd-tier symbol to a one-cell glyph", () => {
    for (const name of SYMBOL_NAMES) {
      const value = symbolFor(name, "nerd",);
      const message = `nerd symbol "${name}" must occupy one cell, got visibleWidth=${visibleWidth(value,)} for ${
        JSON.stringify(
          value,
        )
      }`;

      expect(visibleWidth(value,), message,).toBe(1,);
      expect(truncateToWidth(value, 1,), message,).toBe(value,);
    }
  });
});

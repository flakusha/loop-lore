// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { TUI_DEFAULTS, TUI_SYMBOL_MODES, tuiMeta, TuiSection, type TuiSymbolMode, } from "./tui";

describe("TUI_SYMBOL_MODES", () => {
  it("contains exactly the supported symbol modes", () => {
    expect([...TUI_SYMBOL_MODES,],).toEqual(["auto", "always", "never",],);
  });

  it("is readonly at the type level and free of duplicates", () => {
    expect(new Set(TUI_SYMBOL_MODES,).size,).toBe(TUI_SYMBOL_MODES.length,);
  });

  it("accepts every listed mode as a TuiSymbolMode and defaults to auto", () => {
    const modes: readonly TuiSymbolMode[] = TUI_SYMBOL_MODES;
    expect(modes,).toContain(TUI_DEFAULTS.symbols,);
    expect(TUI_DEFAULTS.symbols,).toBe("auto",);
  });

  it("rejects unlisted modes as a TuiSymbolMode source", () => {
    const modes: readonly string[] = TUI_SYMBOL_MODES;
    expect(modes,).not.toContain("nerd",);
    expect(modes,).not.toContain("",);
  });

  it("mirrors the modes into the tui.symbols JSON-schema enum", () => {
    expect(tuiMeta.properties.symbols.enum,).toEqual([...TUI_SYMBOL_MODES,],);
    expect(tuiMeta.properties.symbols.default,).toBe(TUI_DEFAULTS.symbols,);
  });

  it("keeps the section default symbols value inside the mode set", () => {
    const section = new TuiSection();
    expect(TUI_SYMBOL_MODES,).toContain(section.symbols,);
  });
});

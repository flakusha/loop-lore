// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { normalizeSpecies, } from "./avatar";

describe("normalizeSpecies", () => {
  test("trims and collapses internal whitespace while title-casing each word", () => {
    expect(normalizeSpecies("  hIGH   eLF  ",),).toBe("High Elf",);
    expect(normalizeSpecies("wood\telf\nscout",),).toBe("Wood Elf Scout",);
  });

  test("lowercases the tail of each word and uppercases a single letter", () => {
    expect(normalizeSpecies("DWARF",),).toBe("Dwarf",);
    expect(normalizeSpecies("a",),).toBe("A",);
  });

  test("blank input normalizes to an empty string", () => {
    expect(normalizeSpecies("",),).toBe("",);
    expect(normalizeSpecies("   \t\n ",),).toBe("",);
  });

  test("preserves punctuation and only title-cases whitespace-delimited words", () => {
    expect(normalizeSpecies("  half-ORC  ",),).toBe("Half-orc",);
    expect(normalizeSpecies("Dragon (adult)",),).toBe("Dragon (adult)",);
  });
});

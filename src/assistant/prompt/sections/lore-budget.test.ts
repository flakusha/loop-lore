// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { windowWords, } from "./lore-budget";

describe("windowWords", () => {
  test("lowercases and splits on non-alphanumeric runs", () => {
    expect(windowWords("The Dark-Tower, awaits!",),).toEqual(new Set(["the", "dark", "tower", "awaits",],),);
  });

  test("keeps digits and dedupes repeats", () => {
    expect(windowWords("Gate 7 gate GATE 42",),).toEqual(new Set(["gate", "7", "42",],),);
  });

  test("empty and punctuation-only windows yield an empty set", () => {
    expect(windowWords("",),).toEqual(new Set(),);
    expect(windowWords("— … !",),).toEqual(new Set(),);
  });
});

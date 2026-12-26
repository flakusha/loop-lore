// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pins the quests-page numeric form coercion: 0 is a valid priority and must
 * survive create/save; only blank/non-numeric input falls back to the default.
 * Regression for the old `Number(x) || 5` that silently rewrote 0 -> 5.
 */
import { describe, expect, test, } from "bun:test";
import { finiteOr, } from "./quests";

describe("quests page priority coercion", () => {
  test("keeps an explicit 0 instead of the default", () => {
    expect(finiteOr(Number("0",), 5,),).toBe(0,);
    expect(finiteOr(Number(0,), 5,),).toBe(0,);
  });

  test("falls back on blank and non-numeric input", () => {
    expect(finiteOr("", 5,),).toBe(5,);
    expect(finiteOr("abc", 5,),).toBe(5,);
    expect(finiteOr("3", 5,),).toBe(3,);
  });
});

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Locale validation must not accept inherited Object.prototype keys. */
import { describe, expect, test, } from "bun:test";
import { getSupportedLocales, isLocale, } from "./locale-registry";

describe("isLocale", () => {
  test("accepts every registered locale", () => {
    for (const locale of getSupportedLocales()) {
      expect(isLocale(locale,),).toBe(true,);
    }
  });

  test("rejects unknown ids", () => {
    expect(isLocale("xx",),).toBe(false,);
  });

  test("rejects inherited prototype keys", () => {
    for (const key of ["constructor", "toString", "valueOf", "__proto__", "hasOwnProperty",]) {
      expect(isLocale(key,),).toBe(false,);
    }
  });
});

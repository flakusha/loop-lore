// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Locale validation must not accept inherited Object.prototype keys. */
import { describe, expect, test, } from "bun:test";
import { getLocaleInfo, getSupportedLocales, isLocale, } from "./locale-registry";
import type { Locale, } from "./types";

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

describe("getLocaleInfo", () => {
  test("returns metadata for every registered locale", () => {
    for (const locale of getSupportedLocales()) {
      expect(getLocaleInfo(locale,)!.id,).toBe(locale,);
    }
  });

  test("returns undefined for inherited prototype keys", () => {
    for (const key of ["constructor", "toString", "valueOf", "__proto__", "hasOwnProperty",]) {
      expect(getLocaleInfo(key as Locale,),).toBeUndefined();
    }
  });
});

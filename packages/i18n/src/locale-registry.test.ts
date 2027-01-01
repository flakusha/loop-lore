// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Locale validation must not accept inherited Object.prototype keys. */
import { describe, expect, test, } from "bun:test";
import { getLocaleInfo, getSupportedLocales, isLocale, isUiLocaleSelection, UI_LOCALE_AUTO, } from "./locale-registry";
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

describe("isUiLocaleSelection", () => {
  test("accepts the auto sentinel and every registered locale", () => {
    expect(isUiLocaleSelection(UI_LOCALE_AUTO,),).toBe(true,);
    for (const locale of getSupportedLocales()) {
      expect(isUiLocaleSelection(locale,),).toBe(true,);
    }
  });

  test("rejects unknown ids and prototype keys", () => {
    for (const key of ["xx", "", "Auto", "constructor", "toString", "__proto__",]) {
      expect(isUiLocaleSelection(key,),).toBe(false,);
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

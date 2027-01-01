// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Locale Registry
 *
 * Metadata for all supported locales.
 */

import type { Locale, LocaleInfo, } from "./types";

export const LOCALE_REGISTRY: Record<Locale, LocaleInfo> = {
  en: { id: "en", name: "English", nativeName: "English", direction: "ltr", },
  es: { id: "es", name: "Spanish", nativeName: "Español", direction: "ltr", },
  fr: { id: "fr", name: "French", nativeName: "Français", direction: "ltr", },
  de: { id: "de", name: "German", nativeName: "Deutsch", direction: "ltr", },
  ja: { id: "ja", name: "Japanese", nativeName: "日本語", direction: "ltr", },
  ko: { id: "ko", name: "Korean", nativeName: "한국어", direction: "ltr", },
  zh: { id: "zh", name: "Chinese", nativeName: "中文", direction: "ltr", },
  pt: { id: "pt", name: "Portuguese", nativeName: "Português", direction: "ltr", },
  ru: { id: "ru", name: "Russian", nativeName: "Русский", direction: "ltr", },
  ar: { id: "ar", name: "Arabic", nativeName: "العربية", direction: "rtl", },
};

/**
 * Get locale info by ID.
 * @param locale - locale id (e.g. `"en"`, `"ja"`)
 * @returns `LocaleInfo` for the locale, or `undefined` for unknown ids.
 */
export function getLocaleInfo(locale: Locale,): LocaleInfo | undefined {
  // Own-property lookup only: an inherited key (`constructor`, `toString`, …)
  // must resolve to `undefined`, not to the prototype member.
  return Object.hasOwn(LOCALE_REGISTRY, locale,) ? LOCALE_REGISTRY[locale] : undefined;
}

/**
 * Check if a string is a supported locale ID.
 * @param value - candidate string
 * @returns `true` when `value` is a known locale id (TS narrows `value` to `Locale`).
 */
export function isLocale(value: string,): value is Locale {
  return Object.hasOwn(LOCALE_REGISTRY, value,);
}

/**
 * Get all supported locale IDs.
 * @returns array of all locale ids in registry order.
 */
export function getSupportedLocales(): Locale[] {
  return Object.keys(LOCALE_REGISTRY,) as Locale[];
}

/**
 * Sentinel for "follow the browser's language preferences" in the UI-locale
 * setting. `Locale` itself stays concrete-only: this is a selection value,
 * never a renderable locale.
 */
export const UI_LOCALE_AUTO = "auto";

/** A UI-locale selection: an explicit concrete locale or the auto sentinel. */
export type UiLocaleSelection = Locale | typeof UI_LOCALE_AUTO;

/**
 * Check whether a value is a valid UI-locale selection (`"auto"` or a
 * supported concrete locale id).
 * @param value - candidate string
 * @returns `true` when `value` is `"auto"` or a known locale id
 */
export function isUiLocaleSelection(value: string,): value is UiLocaleSelection {
  return value === UI_LOCALE_AUTO || isLocale(value,);
}

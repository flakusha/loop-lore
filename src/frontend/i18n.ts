// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Frontend i18n utilities
 *
 * Shared module for locale loading, key resolution, and locale management.
 * Used by both Alpine app (chat pages) and vanilla UI (non-chat pages).
 */

import { isPluralNode, pluralRuleFor, selectVariant, } from "../i18n/plurals";
import type { Locale, LocaleInfo, TranslationMap, } from "../i18n/types";
import { safeResponseJson, } from "../utils";
import { TranslationMapSchema, } from "../validation/schemas/responses";
import { parseOr, } from "./alpine/validation";
import { feFetch, } from "./fe-fetch";
import { readLocal, writeLocal, } from "./storage";

export type { Locale, LocaleInfo, TranslationMap, };

// Ambient locale preference shared with the Alpine translator
// (src/frontend/alpine/i18n.ts) and chat-utils/time.ts.
declare global {
  var currentLocale: string | undefined;
}

/** All supported locales with metadata */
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

/** Default locale */
export const DEFAULT_LOCALE: Locale = "en";

/** All supported locale IDs */
export const SUPPORTED_LOCALES = Object.keys(LOCALE_REGISTRY,) as Locale[];

/**
 * Active UI locale (set by saveLocale); falls back to the default.
 * Mirrors the same helper in `alpine/chat-utils/time.ts`.
 * @returns {Locale}
 */
function activeLocale(): Locale {
  const saved = globalThis.currentLocale;
  return (SUPPORTED_LOCALES as string[]).includes(saved ?? "",)
    ? saved as Locale
    : DEFAULT_LOCALE;
}

/**
 * Resolve a dot-notation key against a nested translation map.
 *
 * A plural-variant node resolves to the CLDR category for `count` via the
 * active locale's `Intl.PluralRules`, mirroring the server translator
 * (`src/i18n/translator.ts`): numeric count selects the variant, no count (or a
 * non-numeric one) takes `other`, and a category the catalog does not define
 * also falls back to `other`.
 * @param map
 * @param key
 * @param count
 * @returns {string | undefined}
 */
export function resolveKey(
  map: TranslationMap,
  key: string,
  count?: number,
): string | undefined {
  if (typeof key !== "string") { return undefined; }
  const parts = key.split(".",);
  let current: TranslationMap | string = map;

  for (const part of parts) {
    if (typeof current !== "object" || current === null) {
      return undefined;
    }

    // A plural node is a leaf, but a caller may still address a category
    // directly ("key.one"), so keep walking it as an indexable object.
    const next: string | TranslationMap = current[part] as string | TranslationMap;
    if (next === undefined) {
      return undefined;
    }

    current = next;
  }

  if (typeof current === "string") { return current; }
  // A plural node is a leaf VALUE, not a missing key: returning `undefined`
  // here is what made the browser render the raw key instead of "1 item".
  if (!isPluralNode(current,)) { return undefined; }
  // Non-finite or negative counts are not plural counts: the server
  // translator takes `other` for them, so the frontend must too.
  if (count === undefined || !Number.isFinite(count,) || count < 0) { return current.other; }
  return selectVariant(current, pluralRuleFor(activeLocale(),)(count,),);
}

/**
 * Flatten a nested translation map into dot-notation keys.
 * @param map
 * @param prefix
 * @returns {Map<string, string>}
 */
export function flattenTranslations(
  map: TranslationMap,
  prefix = "",
): Map<string, string> {
  const result = new Map<string, string>();

  for (const [key, value,] of Object.entries(map,)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      result.set(fullKey, value,);
    } else if (typeof value === "object" && value !== null) {
      // A plural-variant node is a LEAF, not a subtree: descending into it would
      // publish `key.one` / `key.other` as if they were nested keys.
      if (isPluralNode(value,)) {
        result.set(fullKey, value.other,);
        continue;
      }

      for (const [nestedKey, nestedValue,] of flattenTranslations(value, fullKey,)) {
        result.set(nestedKey, nestedValue,);
      }
    }
  }

  return result;
}

/** Match {param} placeholders for interpolation. */
export const INTERPOLATE_RE = /\{(\w+)\}/g;

/**
 * Interpolate {param} placeholders in a translated string.
 * Accepts numbers so a plural-selected `{count}` renders as "1 item", not "1".
 * @param template
 * @param params
 * @returns {string}
 */
export function interpolate(
  template: string,
  params: Record<string, string | number>,
): string {
  return template.replaceAll(INTERPOLATE_RE, (_, name,) => {
    const value = params[name];
    return value === undefined ? `{${name}}` : String(value,);
  },);
}

/**
 * Load translations for a locale from the server.
 * @param locale
 * @returns The nested translation map, or null on failure.
 */
export async function loadTranslations(locale: string,): Promise<TranslationMap | null> {
  try {
    const res = await feFetch(`/locales/${locale}.json`,);
    if (res.ok) {
      const raw = await safeResponseJson(res,) as any;
      if (raw === null) { throw new Error("Malformed JSON response",); }
      return parseOr(TranslationMapSchema, raw, null as unknown as TranslationMap,) as TranslationMap | null;
    }
  } catch {
    // network error or invalid JSON
  }

  return null;
}

/**
 * Resolve the active locale: an explicit localStorage preference wins, then
 * the server-rendered `<html lang>` (Accept-Language detection), then default.
 * @returns {Locale}
 */
export function getSavedLocale(): Locale {
  const serverLocale = globalThis.document?.documentElement?.lang ?? "";
  const saved = readLocal("locale",) || serverLocale;
  if (saved && (SUPPORTED_LOCALES as string[]).includes(saved,)) {
    return saved as Locale;
  }

  return DEFAULT_LOCALE;
}

/**
 * Save locale preference to localStorage and set cookie for server.
 * @param locale
 * @returns {void}
 */
export function saveLocale(locale: Locale,): void {
  writeLocal("locale", locale,);
  // Cookie for server-side detection (middleware reads this)

  document.cookie = `ll_locale=${locale}; path=/; SameSite=Lax; max-age=31536000`;
  // Update global ref
  globalThis.currentLocale = locale;
  // Set HTML dir attribute for RTL
  const info = LOCALE_REGISTRY[locale];
  if (info) {
    document.documentElement.dir = info.direction;
    document.documentElement.lang = locale;
  }
}

/**
 * Apply RTL direction based on locale.
 * @param locale
 * @returns {void}
 */
export function applyDirection(locale: Locale,): void {
  const info = LOCALE_REGISTRY[locale];
  if (info) {
    document.documentElement.dir = info.direction;
    document.documentElement.lang = locale;
  }
}

/**
 * Create a translator function from loaded translations.
 * Uses dot-notation key resolution with fallback.
 * @param translations - The nested translation map.
 * @param fallbackLocale - Fallback translations (optional).
 * @returns A translator function.
 */
export function createFrontendTranslator(
  translations: TranslationMap,
  fallbackLocale?: TranslationMap,
) {
  return function t(key: string, params?: Record<string, string | number>,): string {
    const count = typeof params?.count === "number" ? params.count : undefined;
    let value = resolveKey(translations, key, count,);
    if (value === undefined && fallbackLocale) {
      value = resolveKey(fallbackLocale, key, count,);
    }

    if (value === undefined) {
      return key;
    }

    if (params) {
      return interpolate(value, params,);
    }

    return value;
  };
}

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Frontend i18n utilities
 *
 * Shared module for locale loading, key resolution, and locale management.
 * Used by both Alpine app (chat pages) and vanilla UI (non-chat pages).
 */

import { matchSupportedLocale, } from "../i18n/bcp47";
import {
  isLocale,
  isUiLocaleSelection,
  LOCALE_REGISTRY,
  UI_LOCALE_AUTO,
  type UiLocaleSelection,
} from "../i18n/locale-registry";
import { isPluralNode, pluralRuleFor, selectVariant, } from "../i18n/plurals";
import { DEFAULT_I18N_CONFIG, type Locale, type LocaleInfo, type TranslationMap, } from "../i18n/types";
import { safeResponseJson, } from "../utils";
import { TranslationMapSchema, } from "../validation/schemas/responses";
import { parseOr, } from "./alpine/validation";
import { feFetch, } from "./fe-fetch";
import { readLocal, removeLocal, writeLocal, } from "./storage";

export type { Locale, LocaleInfo, TranslationMap, };
export { LOCALE_REGISTRY, UI_LOCALE_AUTO, };
export type { UiLocaleSelection, };

// Ambient locale preference shared with the Alpine translator
// (src/frontend/alpine/i18n.ts) and chat-utils/time.ts.
declare global {
  var currentLocale: string | undefined;
}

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
 * Ordered locale tags the browser prefers, most preferred first:
 * `navigator.languages`, then `navigator.language`, then the server-rendered
 * `<html lang>`.
 * @returns {string[]}
 */
function preferredLocaleTags(): string[] {
  const nav = globalThis.navigator as Navigator | undefined;
  const tags: string[] = [...(nav?.languages ?? []),];
  if (nav?.language) { tags.push(nav.language,); }
  const serverLocale = globalThis.document?.documentElement?.lang;
  if (serverLocale) { tags.push(serverLocale,); }
  return tags;
}

/**
 * Resolve the browser-preferred locale against the supported registry:
 * `navigator.languages` -> `navigator.language` -> `<html lang>` -> default.
 * @returns {Locale}
 */
export function resolveAutoLocale(): Locale {
  return matchSupportedLocale(preferredLocaleTags(), SUPPORTED_LOCALES, DEFAULT_I18N_CONFIG.fallbackMap,) ??
    DEFAULT_LOCALE;
}

/**
 * The stored UI-locale selection: an explicit locale, or the auto sentinel
 * when nothing (or `"auto"`) is pinned.
 * @returns {UiLocaleSelection}
 */
export function getSavedLocaleSelection(): UiLocaleSelection {
  const saved = readLocal("locale",);
  if (saved === null) { return UI_LOCALE_AUTO; }
  if (isUiLocaleSelection(saved,)) { return saved; }
  removeLocal("locale",);
  return UI_LOCALE_AUTO;
}

/**
 * Resolve the active locale for rendering. An explicit stored preference
 * wins; in auto mode the server-rendered `<html lang>` is authoritative
 * (avoids a hydration flash), then browser preferences, then default.
 * @returns {Locale}
 */
export function getSavedLocale(): Locale {
  const selection = getSavedLocaleSelection();
  if (selection !== UI_LOCALE_AUTO) { return selection; }

  const serverLocale = globalThis.document?.documentElement?.lang ?? "";
  return isLocale(serverLocale,) ? serverLocale : resolveAutoLocale();
}

/**
 * Save a UI-locale selection. A concrete locale is written to localStorage and
 * the `ll_locale` cookie for server detection; `"auto"` clears both pins so the
 * next request negotiates from browser preferences. The effective locale
 * after clearing resolves via `getSavedLocale()` (html-first) — the same
 * rule as hydration, so the in-session catalog matches the next reload.
 * @param selection
 * @returns {void}
 */
export function saveLocale(selection: UiLocaleSelection,): void {
  if (selection === UI_LOCALE_AUTO) {
    removeLocal("locale",);
    document.cookie = "ll_locale=; path=/; SameSite=Lax; max-age=0";
    const resolved = getSavedLocale();
    globalThis.currentLocale = resolved;
    applyDirection(resolved,);
    return;
  }

  writeLocal("locale", selection,);
  // Cookie for server-side detection (middleware reads this)
  document.cookie = `ll_locale=${selection}; path=/; SameSite=Lax; max-age=31536000`;
  globalThis.currentLocale = selection;
  applyDirection(selection,);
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

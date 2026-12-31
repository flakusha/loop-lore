// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Locale Loader
 *
 * Loads and caches locale files from the filesystem.
 * Server-side only (uses fs).
 */

import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { TtlCache, } from "../cache/ttl-cache";
import { jsonParseOr, } from "../utils";
import { isLocale, } from "./locale-registry";
import { flattenTranslations, } from "./translator";
import type { FlatTranslationMap, Locale, TranslationMap, } from "./types";

/** In-memory cache: locale → flattened translations */
const localeCache = new TtlCache<FlatTranslationMap>();

/** Raw nested cache (for export) */
const rawCache = new TtlCache<TranslationMap>();

/** Path to locales directory */
// TODO(env): bun-only — import.meta.dir; add node shim when node target lands.
const LOCALES_DIR = join(import.meta.dir, "../public/locales",);

/**
 * Load a locale file and cache it.
 * @param locale - locale id to load
 * @returns flattened translations for the locale (cached after first call). Returns empty map on read failure.
 */
export function loadLocale(locale: Locale,): FlatTranslationMap {
  // Defense in depth: every live caller validates, but a cast string must
  // never become a path segment.
  if (!isLocale(locale,)) { return new Map(); }

  const cached = localeCache.get(locale,);
  if (cached) { return cached; }

  try {
    const filePath = join(LOCALES_DIR, `${locale}.json`,);
    const raw = readFileSync(filePath, "utf8",);
    const translations = jsonParseOr<TranslationMap>(raw, {},);

    rawCache.set(locale, translations,);
    const flat = flattenTranslations(translations,);
    localeCache.set(locale, flat,);

    return flat;
  } catch {
    // Return empty map on load failure (fallback chain handles missing locales)
    return new Map();
  }
}

/**
 * Load locale synchronously (same as loadLocale, but explicit naming).
 * @param locale - locale id to load
 * @returns flattened translations for the locale.
 */
export function loadLocaleSync(locale: Locale,): FlatTranslationMap {
  return loadLocale(locale,);
}

/**
 * Get raw nested translations for a locale (used by export tools).
 * @param locale - locale id
 * @returns the nested `TranslationMap`, or `undefined` if not loaded and load failed.
 */
export function getRawTranslations(locale: Locale,): TranslationMap | undefined {
  const cached = rawCache.get(locale,);
  if (cached !== undefined) { return cached; }

  loadLocale(locale,);
  return rawCache.get(locale,);
}

/**
 * Clear the locale cache (for testing).
 * @returns {void}
 */
export function clearLocaleCache(): void {
  localeCache.clear();
  rawCache.clear();
}

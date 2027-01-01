// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI translations: one call-time bridge over the web i18n context.
 *
 * The shell has no HTTP request to detect a locale from, so the operator
 * selects one with LOOP_LORE_LOCALE. Invalid values fall back to en; every
 * failure path renders a key or the translated string, never an exception.
 */

import { isLocale, } from "../i18n/locale-registry";
import type { Locale, TranslatorFn, } from "../i18n/types";
import { createI18nContext, } from "../middleware/i18n";

const translators = new Map<Locale, TranslatorFn>();

let configuredLocale: Locale | undefined;

/** Set the `[tui].locale` boot value; env LOOP_LORE_LOCALE still wins. */
export function setTuiLocale(raw?: string,): void {
  configuredLocale = raw && isLocale(raw,) ? raw as Locale : undefined;
}

/** @returns the effective runtime locale: env override, config, then en */
export function tuiConfiguredLocale(): Locale | undefined {
  const raw = process.env.LOOP_LORE_LOCALE?.trim().toLowerCase();
  return raw && isLocale(raw,) ? raw as Locale : configuredLocale;
}

function tuiLocale(): Locale {
  return tuiConfiguredLocale() ?? "en";
}

/**
 * Translate a persistent shell string.
 * @param key - dotted catalog key under tui
 * @param params - interpolation values
 * @returns translated text, or the key if anything fails
 */
export function tuiT(key: string, params?: Record<string, string | number>,): string {
  try {
    const locale = tuiLocale();
    let translator = translators.get(locale,);
    if (!translator) {
      translator = createI18nContext(locale,).t;
      translators.set(locale, translator,);
    }

    return translator(key, params,);
  } catch {
    return key;
  }
}

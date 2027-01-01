// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * i18n Middleware
 *
 * Detects locale from request and provides translator function.
 * Detection priority: Cookie → Accept-Language → default
 */

import { matchSupportedLocale, } from "../i18n/bcp47";
import { loadLocale, } from "../i18n/locale-loader";
import { isLocale, UI_LOCALE_AUTO, } from "../i18n/locale-registry";
import { createTranslator, } from "../i18n/translator";
import { DEFAULT_I18N_CONFIG, } from "../i18n/types";
import type { I18nConfig, Locale, } from "../i18n/types";

/**
 * Parse Accept-Language header and extract locale preferences.
 * @param header
 * @returns {string[]}
 */
export function parseAcceptLanguage(header: string,): string[] {
  const parsed: { lang: string; q: number }[] = [];
  for (const part of header.split(",",)) {
    const [raw,] = part.trim().split(";", 1,);
    const lang = raw?.trim();
    if (!lang) { continue; }
    // Parse the optional q-value; invalid q falls back to 1, q<=0 means
    // "not acceptable" (RFC 7231) and is excluded.
    const qStr = part.split(";", 2,)[1];
    const qRaw = qStr ? Number(qStr.split("=", 2,)[1] ?? 1,) : 1;
    const q = Number.isFinite(qRaw,) ? Math.min(1, Math.max(0, qRaw,),) : 1;
    if (q <= 0) { continue; }
    parsed.push({ lang, q, },);
  }

  // Highest preference first, honoring client-declared q-values.
  return Array.from(parsed.toSorted((a, b,) => b.q - a.q), (e,) => e.lang,);
}

/**
 * Detect locale from request.
 *
 * Priority:
 * 1. Cookie: ll_locale=xx
 * 2. Accept-Language header (parse q-values)
 * 3. Server default
 * @param request
 * @param config
 * @returns {Locale}
 */
export function detectLocale(
  request: Request,
  config: I18nConfig = DEFAULT_I18N_CONFIG,
): Locale {
  return detectFromCookie(request, config,) ??
    detectFromAcceptLanguage(request, config,) ??
    config.defaultLocale;
}

/**
 * Try to detect locale from ll_locale cookie.
 * @param request
 * @param config
 */
function detectFromCookie(
  request: Request,
  config: I18nConfig,
): Locale | undefined {
  const cookieHeader = request.headers.get("Cookie",);
  if (!cookieHeader) { return undefined; }

  const match = /(?:^|;\s*)ll_locale=([^;]*)/.exec(cookieHeader,);
  const raw = match?.[1]?.trim().toLowerCase();
  // `auto` (or an empty/unsupported value) is not an explicit choice: fall
  // through to Accept-Language negotiation.
  if (!raw || raw === UI_LOCALE_AUTO) { return undefined; }

  return isLocale(raw,) && config.supportedLocales.includes(raw,) ? raw : undefined;
}

/**
 * Try to detect locale from Accept-Language header.
 * @param request
 * @param config
 */
function detectFromAcceptLanguage(
  request: Request,
  config: I18nConfig,
): Locale | undefined {
  const acceptLang = request.headers.get("Accept-Language",);
  if (!acceptLang) { return undefined; }

  const parsed = parseAcceptLanguage(acceptLang,);
  return matchSupportedLocale(parsed, config.supportedLocales, config.fallbackMap,);
}

/**
 * Create i18n context for a request.
 * Loads translations and creates translator function.
 * @param locale
 * @param config
 * @returns {{ locale: Locale; t: TranslatorFn; }}
 */
export function createI18nContext(
  locale: Locale,
  config: I18nConfig = DEFAULT_I18N_CONFIG,
) {
  const primary = loadLocale(locale,);

  // Load fallback if different from primary
  const fallbackLocale = config.fallbackMap[locale] ?? config.defaultLocale;
  const fallback = fallbackLocale === locale ? undefined : loadLocale(fallbackLocale,);

  const t = createTranslator({ primary, fallback, locale, },);

  return { locale, t, };
}

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { startInputModeTracking, } from "../a11y/responsive";
import { $, } from "../dom";
import {
  applyDirection,
  getSavedLocale,
  getSavedLocaleSelection,
  type Locale,
  resolveKey,
  saveLocale,
  type TranslationMap,
  UI_LOCALE_AUTO,
  type UiLocaleSelection,
} from "../i18n";
import { readLocal, writeLocal, } from "../storage";
import { enforceAgeGate, } from "./age-gate";
import { registerGotoKeynavHandlers, } from "./keynav-goto";
import { log as rootLog, } from "./logger";
import { initTelemetry, } from "./telemetry";

const log = rootLog.child({ module: "app", },);

// Captured while the core bundle evaluates, before locale-init.js rewrites
// <html lang>; keeps the server-injected catalog authoritative on first visit.
const injectedLocale = (globalThis.document?.documentElement?.lang ?? "") as Locale;

function appFactory() {
  return {
    toasts: [] as Array<{ type: string; msg: string; icon: string }>,
    currentTheme: "default",
    sidebarOpen: false,
    currentLocale: getSavedLocale(),
    // Stored selection ("auto" or an explicit locale) vs. the effective locale.
    localeMode: getSavedLocaleSelection(),
    // Seed from server-injected translations so Alpine bindings resolve
    // immediately, without waiting for the async loadLocale() fetch.
    localeStrings: (globalThis.__localeStrings ?? {}) as unknown as TranslationMap,
    pageTitle: "loop-lore",
    /** Unsubscribe for the app-global keynav `goto-*` consumers. */
    _keynavUnsub: null as (() => void) | null,

    /**
     * @param {string} key
     * @param {string} fallback
     * @returns {string}
     */
    __(key: string, fallback?: string,): string {
      const value = resolveKey(this.localeStrings as TranslationMap, key,);
      return value ?? fallback ?? key;
    },

    /**
     * @returns {void}
     */
    init() {
      initTelemetry();
      // App-global input-mode tracker (touch-user/mouse-user body classes).
      // init() re-runs across htmx body swaps; the singleton in a11y/
      // responsive.ts keeps this a once-per-page-load start.
      startInputModeTracking();
      const initCount = (globalThis.__appInitCount ?? 0) + 1;
      globalThis.__appInitCount = initCount;
      log.debug("init", { initCount, },);

      const savedTheme = readLocal("theme-preference",);
      if (savedTheme) {
        this.currentTheme = savedTheme;
      }

      this.applyTheme(this.currentTheme,);

      // Gated user → verification screen. `<body x-data="app()">` is on every
      // layout-wrapped page, so this is the one place a landed user always
      // passes through. Fire-and-forget: never blocks init, and enforceAgeGate
      // returns early on /views/age-gate itself, so it cannot loop.
      void enforceAgeGate();

      // Load saved locale (cookie already set by server)
      this.localeMode = getSavedLocaleSelection();
      const locale = getSavedLocale();
      this.currentLocale = locale;
      applyDirection(locale,);
      this.loadLocale(locale,);

      // App-global keynav `goto-*` consumers. The root component owns them:
      // the sidebar outlives htmx swaps of #app-root, so they must not be
      // torn down with a swapped page.
      this._keynavUnsub?.();
      this._keynavUnsub = registerGotoKeynavHandlers();
    },

    /**
     * @returns {void}
     */
    destroy() {
      this._keynavUnsub?.();
      this._keynavUnsub = null;
    },

    /**
     * @param {string} themeId
     * @returns {void}
     */
    applyTheme(themeId: string,) {
      const themes = globalThis.__THEMES ?? [];
      if (!themeId || themes.every((t: { id: string },) => t.id !== themeId)) { return; }
      // ponytail: stylesheet link disabled flags are DOM-level; kept.
      for (const t of themes) {
        const link = $<HTMLLinkElement>(`#theme-${t.id}`,);
        if (link) { link.disabled = t.id !== themeId; }
      }

      document.body.classList.toggle("theme-no-icons", themeId === "no-icons",);
      writeLocal("theme-preference", themeId,);
    },

    /**
     * @param {string} type
     * @returns {string}
     */
    iconFor(type: string,) {
      const icons: Record<string, string> = { success: "✓", error: "✗", info: "ℹ", warning: "⚠", };
      return icons[type] || "ℹ";
    },

    /**
     * @returns {void}
     */
    closeAllModals() {
      this.sidebarOpen = false;
      if (!globalThis.Alpine) { return; }
      const ui = Alpine.store("ui",);
      if (ui) {
        for (const key of Object.keys(ui,)) {
          if (typeof ui[key] === "boolean") {
            ui[key] = false;
          }
        }
      }
    },

    /**
     * @param {string} locale
     * @returns {Promise<void>}
     */
    async loadLocale(locale: string,) {
      if (locale === injectedLocale && Object.keys(globalThis.__localeStrings ?? {},).length > 0) {
        applyDirection(locale as Locale,);
        return;
      }

      try {
        const res = await apiFetch(`/locales/${locale}.json`,);
        if (res.ok) {
          const strings = (await safeResponseJson(res,)) as (TranslationMap) | null;
          if (strings === null) { throw new Error("Malformed JSON response",); }
          this.localeStrings = strings;
          globalThis.__localeStrings = strings as unknown as Record<string, string>;
          applyDirection(locale as Locale,);
        }
      } catch (error) {
        log.warn("Failed to load locale", { error: String(error,), },);
        // fallback to key display
      }
    },

    /**
     * @param {string} type
     * @param {string} message
     * @returns {void}
     */
    toast(type: string, message: string,) {
      this.toasts.push({ type, msg: message, icon: this.iconFor(type,), },);
      setTimeout(() => this.toasts.shift(), 5000,);
    },

    /**
     * @param {string} themeId
     * @returns {void}
     */
    setTheme(themeId: string,) {
      this.currentTheme = themeId;
      this.applyTheme(themeId,);
    },

    /**
     * @returns {any}
     */
    getThemeName() {
      const themes = globalThis.__THEMES ?? [];
      const theme = themes.find((t: { id: string },) => t.id === this.currentTheme);
      return theme ? theme.name : "Default";
    },

    /**
     * @param {string} localeId
     * @returns {void}
     */
    setLocale(localeId: string,) {
      if (localeId === UI_LOCALE_AUTO) {
        saveLocale(UI_LOCALE_AUTO,);
        this.localeMode = UI_LOCALE_AUTO;
        // saveLocale() already resolved the effective locale (html-first) and
        // applied direction; reuse it instead of resolving auto a second time.
        const resolved = globalThis.currentLocale as Locale;
        this.currentLocale = resolved;
        this.loadLocale(resolved,);
        return;
      }

      saveLocale(localeId as Locale,);
      this.currentLocale = localeId as Locale;
      this.localeMode = localeId as UiLocaleSelection;
      this.loadLocale(localeId,);
    },

    /**
     * @returns {Promise<void>}
     */
    async logout() {
      try {
        await apiFetch("/api/v1/auth/logout", { method: "POST", },);
      } catch {
        // best-effort: clear client session regardless of response
      } finally {
        globalThis.location.assign("/views/login",);
      }
    },
  };
}

globalThis.app = appFactory;

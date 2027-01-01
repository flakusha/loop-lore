// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { isLocale, UI_LOCALE_AUTO, } from "../../../i18n/locale-registry";
import { isRecord, safeJsonStringify, safeResponseJson, } from "../../../utils";
import { $, } from "../../dom";
import { storageGet, } from "../../storage";
import { t, } from "../i18n";
import { isLocalInferenceOptedIn, } from "../local-inference";
import { log as rootLog, } from "../logger";
import { fetchProviderList, } from "../provider-list";
import { applyLocalePin, applyThemePreference, } from "./api";
import { nsfwConsentSettings, } from "./nsfw-consent";
import type { LocaleInfoArray, SettingsState, } from "./types";

const log = rootLog.child({ module: "settings", },);

/**
 * A stored locale is an explicit choice only when it names a supported locale;
 * anything else (missing, empty, auto, unsupported id) means no explicit pin.
 * @param value - raw users.settings.locale value
 */
function explicitLocale(value: unknown,): string | null {
  return typeof value === "string" && isLocale(value,) ? value : null;
}

/** The settings fields restored from device storage for an anonymous session. */
type DevicePreferences = Pick<
  SettingsState,
  "theme" | "locale" | "enterToSend" | "autoScroll" | "inlinePreview" | "tablesAsCards" | "detailLevel"
>;

/**
 * Restore the device-persisted preferences for an anonymous session. Account
 * sessions skip this: their server blob is authoritative.
 * @param target - the settings state to populate
 */
function restoreDevicePreferences(target: DevicePreferences,): void {
  const savedTheme = storageGet("local", "theme-preference",);
  if (savedTheme) { target.theme = savedTheme; }
  const savedLocale = storageGet("local", "locale",);
  if (savedLocale) { target.locale = explicitLocale(savedLocale,) ?? UI_LOCALE_AUTO; }
  const enter = storageGet("local", "chat-enter-to-send",);
  if (enter !== null) { target.enterToSend = enter === "1"; }
  const scroll = storageGet("local", "chat-auto-scroll",);
  if (scroll !== null) { target.autoScroll = scroll === "1"; }
  const preview = storageGet("local", "chat-inline-preview",);
  if (preview !== null) { target.inlinePreview = preview === "1"; }
  const tables = storageGet("local", "chat-tables-as-cards",);
  if (tables !== null) { target.tablesAsCards = tables === "1"; }
  const detail = storageGet("local", "chat-detail-level",);
  if (detail) { target.detailLevel = detail; }
}

/** String-valued settings copied verbatim from the stored blob. */
const STRING_SETTING_KEYS = [
  "displayName",
  "birthDate",
  "theme",
  "contentLocale",
  "provider",
  "apiEndpoint",
  "model",
  "detailLevel",
] as const;

/** Boolean chat preferences; `false` is a stored choice, not a missing key. */
const BOOLEAN_SETTING_KEYS = ["enterToSend", "autoScroll", "inlinePreview", "tablesAsCards",] as const;

/**
 * Copy the string-valued settings the server actually returned.
 * @param target - the settings state to populate
 * @param settings - parsed users.settings blob
 */
function applyStringSettings(target: SettingsState, settings: Record<string, unknown>,): void {
  for (const key of STRING_SETTING_KEYS) {
    const value = settings[key];
    if (typeof value === "string") { target[key] = value; }
  }
}

/**
 * Resolve the UI locale: an explicit supported pin wins, anything else follows
 * the browser. Legacy accounts have no locale key at all, so their default is
 * auto; anonymous sessions keep the device pin restored in init().
 * @param target - the settings state to populate
 * @param settings - parsed users.settings blob
 */
function applyLocaleSetting(target: SettingsState, settings: Record<string, unknown>,): void {
  if (typeof settings.locale === "string") {
    target.locale = explicitLocale(settings.locale,) ?? UI_LOCALE_AUTO;
  } else if (typeof __USER_ID === "string" && __USER_ID !== "") {
    target.locale = UI_LOCALE_AUTO;
  }
}

/**
 * Apply the numeric, boolean and theme settings. Only real booleans are
 * trusted so a missing key keeps the device-local default.
 * @param target - the settings state to populate
 * @param settings - parsed users.settings blob
 */
function applyScalarSettings(target: SettingsState, settings: Record<string, unknown>,): void {
  if (typeof settings.maxTokens === "number") { target.maxTokens = settings.maxTokens; }
  if (typeof settings.temperature === "number") { target.temperature = settings.temperature; }

  for (const key of BOOLEAN_SETTING_KEYS) {
    const value = settings[key];
    if (typeof value === "boolean") { target[key] = value; }
  }

  if (typeof settings.theme === "string") { applyThemePreference(target.theme,); }
}

/**
 * @throws {Error}
 * @returns {Partial<SettingsState> & ThisType<SettingsState>}
 */
export function general(): Partial<SettingsState> & ThisType<SettingsState> {
  // Whether the last loadSettings() applied a successful server response.
  // init() may only clear a device/SSR locale pin on real server data: after
  // a failed fetch locale is just the local "auto" default.
  let settingsApplied = false;
  return {
    // NSFW consent + blur-preference members live in nsfw-consent.ts (size gate).
    ...nsfwConsentSettings(),

    /**
     * @returns {Promise<void>}
     */
    async init() {
      // Only anonymous sessions restore from the device. For an account,
      // loadSettings() below is authoritative — a stale local value must not
      // win over the persisted users.settings blob.
      if (typeof __USER_ID !== "string" || __USER_ID === "") { restoreDevicePreferences(this,); }

      this.localInferenceOptIn = isLocalInferenceOptedIn();
      await this.loadLocales();
      await this.loadProviders();
      await this.loadSettings();
      // loadSettings() only reads; when the server actually resolved the
      // locale to auto no pin should survive, so the stale device/SSR pin is
      // cleared here, in the explicit load action, not inside the read. A
      // failed fetch leaves the local "auto" default behind and must not
      // drop an explicit device pin.
      if (settingsApplied && this.locale === UI_LOCALE_AUTO) { applyLocalePin(UI_LOCALE_AUTO,); }
      await this.loadNsfwConsent();
      await this.loadPendingRestart();
      await this.loadQuotaState();
    },

    /**
     * @returns {Promise<void>}
     */
    async loadLocales() {
      try {
        const res = await apiFetch("/api/v1/i18n/locales", { headers: { Accept: "application/json", }, },);
        if (res.ok) {
          const data = await safeResponseJson(res,) as any;
          if (data === null) { throw new Error("Malformed JSON response",); }
          this.locales = data.locales as LocaleInfoArray;
        }
      } catch (error) {
        log.warn("loadLocales failed", { error: String(error,), },);
        // Fallback to default locales
        this.locales = [
          { id: "en", name: "English", nativeName: "English", direction: "ltr", },
          { id: "es", name: "Spanish", nativeName: "Español", direction: "ltr", },
          { id: "fr", name: "French", nativeName: "Français", direction: "ltr", },
          { id: "de", name: "German", nativeName: "Deutsch", direction: "ltr", },
          { id: "ja", name: "Japanese", nativeName: "日本語", direction: "ltr", },
          { id: "ko", name: "Korean", nativeName: "한국어", direction: "ltr", },
          { id: "zh", name: "Chinese", nativeName: "中文", direction: "ltr", },
          { id: "pt", name: "Portuguese", nativeName: "Português", direction: "ltr", },
          { id: "ru", name: "Russian", nativeName: "Русский", direction: "ltr", },
          { id: "ar", name: "Arabic", nativeName: "العربية", direction: "rtl", },
        ];
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async loadSettings() {
      settingsApplied = false;
      try {
        const res = await apiFetch("/api/v1/settings", { headers: { Accept: "application/json", }, },);
        if (res.ok) {
          const settings = (await safeResponseJson(res,)) as (Record<string, unknown>) | null;
          if (settings === null) { throw new Error("Malformed JSON response",); }
          applyStringSettings(this, settings,);
          applyLocaleSetting(this, settings,);
          applyScalarSettings(this, settings,);
          settingsApplied = true;
        }
      } catch (error) {
        log.warn("loadSettings failed", { error: String(error,), },);
      }

      this.loaded = true;
    },

    /**
     * Load the provider dropdown. The provider list is admin-gated, so a
     * non-admin gets a 403: the dropdown keeps only its "Custom" entry and
     * the notice says why instead of the list silently disappearing.
     * @returns {Promise<void>}
     */
    async loadProviders() {
      const outcome = await fetchProviderList();
      this.providerListNotice = outcome.notice;
      if (outcome.notice !== "") { return; }

      const healthy: { name: string; label: string; status: string }[] = [];
      for (const p of outcome.providers) {
        if (p.status === "healthy") { healthy.push(p,); }
      }

      this.providerList = healthy;
    },

    /**
     * @returns {Promise<void>}
     */
    async saveGeneral() {
      await this.persistSettings({
        displayName: this.displayName,
        birthDate: this.birthDate,
        theme: this.theme,
        locale: this.locale,
        contentLocale: this.contentLocale,
      },);
    },

    /**
     * Handle a locale switch from the preferences select.
     * Persists the choice, sets the server-side locale cookie, then reloads so
     * the server re-serves views rendered in the new locale.
     */
    async onLocaleChange() {
      await this.saveGeneral();
      // Cookie is read by server-side locale detection on reload.
      if (this.locale === UI_LOCALE_AUTO) {
        // Auto means no pin: expire it so Accept-Language wins again.
        document.cookie = "ll_locale=; path=/; SameSite=Lax; max-age=0";
      } else {
        document.cookie = `ll_locale=${this.locale}; path=/; SameSite=Lax; max-age=31536000`;
      }

      globalThis.location.reload();
    },

    /**
     * Handle a content-locale switch: persists users.settings.contentLocale
     * only — the UI-locale cookie is deliberately untouched (separate
     * concern; FEAT-language-selection-three-level).
     * @returns {Promise<void>}
     */
    async onContentLocaleChange() {
      await this.persistSettings({ contentLocale: this.contentLocale, },);
    },

    /**
     * @returns {Promise<void>}
     */
    async exportAllData() {
      try {
        const res = await apiFetch("/api/v1/settings/export",);
        if (!res.ok) {
          showToast("error", t("toasts.exportFailed",),);
          return;
        }

        const blob = await res.blob();
        const url = URL.createObjectURL(blob,);
        const a = document.createElement("a",);
        a.href = url;
        a.download = "loop-lore-export.zip";
        document.body.append(a,);
        a.click();
        a.remove();
        showToast("success", t("toasts.exportDownloaded",),);
        setTimeout(() => URL.revokeObjectURL(url,), 1000,);
      } catch (error) {
        log.warn("exportAllData failed", { error: String(error,), },);
        showToast("error", t("toasts.exportFailed",),);
      }
    },

    /**
     * Import a chat from a loop-lore JSON export or a SillyTavern JSONL file.
     * @param event - the file input's change event
     * @returns {Promise<void>}
     */
    async importChats(event: Event,) {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      input.value = "";
      if (!file) { return; }

      try {
        const payload = safeJsonStringify({ content: await file.text(), filename: file.name, },);
        if (!payload.ok) {
          showToast("error", t("status.systemsImportFailed",),);
          return;
        }

        const res = await apiFetch("/api/v1/chats/import", {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: payload.value,
        },);

        if (!res.ok) {
          const body = await safeResponseJson(res,);
          const message = isRecord(body,) && typeof body.error === "string"
            ? body.error
            : t("status.systemsImportFailed",);

          showToast("error", message,);
          return;
        }

        showToast("success", t("status.systemsImportComplete",),);
      } catch (error) {
        log.warn("importChats failed", { error: String(error,), },);
        showToast("error", t("status.systemsImportFailed",),);
      }
    },

    /**
     * @returns {void}
     */
    onConfirmDeleteInput() {
      const btn = $<HTMLButtonElement>("#delete-all-btn",);
      if (btn) { btn.disabled = this.confirmDeleteText !== "DELETE"; }
    },

    /**
     * @throws {Error}
     * @returns {Promise<void>}
     */
    async deleteAllData() {
      if (this.confirmDeleteText !== "DELETE") { return; }
      if (!confirm(t("settings.confirmFactoryReset",),)) { return; }
      try {
        const res = await apiFetch("/api/v1/users/me", { method: "DELETE", },);
        if (!res.ok) { throw new Error("Delete failed",); }
        globalThis.location.href = "/views/login";
      } catch (error) {
        log.warn("deleteAllData failed", { error: String(error,), },);
        showToast("error", t("toasts.failedDelete",),);
      }
    },
  };
}

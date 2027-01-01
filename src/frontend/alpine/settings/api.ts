// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { UI_LOCALE_AUTO, } from "../../../i18n/locale-registry";
import { $, } from "../../dom";
import { removeLocal, writeLocal, } from "../../storage";
import { jsonBody, } from "../json";
import { log as rootLog, } from "../logger";
import type { SettingsState, } from "./types";

const log = rootLog.child({ module: "settings", },);

/**
 * Apply a theme id to the shipped stylesheet links and body class. Shared by
 * the write path and by server hydration so both render the same theme.
 * @param theme - theme id, checked against the shipped theme list
 */
export function applyThemePreference(theme: string,): void {
  const themes = __THEMES ?? [];
  if (themes.every((t,) => t.id !== theme)) { return; }
  for (const t of themes) {
    const link = $<HTMLLinkElement>(`#theme-${t.id}`,);
    if (link) { link.disabled = t.id !== theme; }
  }

  document.body.classList.toggle("theme-no-icons", theme === "no-icons",);
}

/**
 * Mirror the locale choice to the device store. An explicit locale is pinned;
 * "auto" clears the pin so the server negotiates from Accept-Language.
 * @param locale - selected locale id or "auto"
 */
export function applyLocalePin(locale: string,): void {
  if (locale === UI_LOCALE_AUTO) {
    removeLocal("locale",);
    document.cookie = "ll_locale=; path=/; SameSite=Lax; max-age=0";
    return;
  }

  writeLocal("locale", locale,);
}

/** @param value - Alpine app data from the root `[x-data]` element */
function hasSetLocale(value: unknown,): value is { setLocale: (locale: string,) => void } {
  return typeof value === "object" && value !== null && "setLocale" in value &&
    typeof value.setLocale === "function";
}

/**
 * Whether the selected provider can be probed through the server-side
 * test-connection route. Custom has no server-registered instance and other
 * names absent from a known server list are not probeable either.
 */
export function canTestProviderConnection(
  provider: string,
  providerList: { name: string; label: string; status: string }[] | undefined,
): boolean {
  if (provider === "Custom") { return false; }
  if (!Array.isArray(providerList,) || providerList.length === 0) { return true; }
  return providerList.some((p,) => p.name === provider);
}
/**
 * @returns {Partial<SettingsState> & ThisType<SettingsState>}
 */
export function api(): Partial<SettingsState> & ThisType<SettingsState> {
  return {
// hint: Logic changed on both sides. Requires understanding intent of each change.
// hint: Logic changed on both sides. Requires understanding intent of each change.
    apiTestNotice: "",
    apiTestOk: false,

    /**
     * @returns {Promise<void>}
     */
    async saveApi() {
      this.saving = true;
      try {
        const payload: Record<string, unknown> = {
          provider: this.provider,
          model: this.model,
          maxTokens: this.maxTokens,
          temperature: this.temperature,
        };

        if (this.apiEndpoint) { payload.apiEndpoint = this.apiEndpoint; }
        if (this.apiKey) { payload.apiKey = this.apiKey; }
        await this.persistSettings(payload,);
        this.apiKey = "";
      } finally {
        this.saving = false;
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async testConnection() {
      this.apiTestNotice = "";
      this.apiTestOk = false;

      const provider = typeof this.provider === "string" ? this.provider.trim() : "";
      if (provider === "") {
        this.apiTestNotice = "Select a provider before testing the connection.";
        return;
      }

      try {
        const res = await apiFetch("/api/v1/generation/test-connection", {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ provider, model: this.model, },),
        },);

        let payload: unknown = null;
        try {
          payload = await res.json();
        } catch {
          payload = null;
        }

        const data = payload && typeof payload === "object"
          ? payload as Record<string, unknown>
          : null;

        const ok = res.ok && data?.ok === true;
        const status = typeof data?.status === "string" ? data.status : (ok ? "ok" : "error");
        const errorMessage = typeof data?.error === "string" && data.error !== ""
          ? data.error
          : (typeof data?.message === "string" && data.message !== "" ? data.message : "");

        if (ok) {
          this.apiTestOk = true;
          this.apiTestNotice = `Connection ok (${status}).`;
          log.info("Connection test succeeded", { provider, },);
          return;
        }

        this.apiTestOk = false;
        this.apiTestNotice = errorMessage !== ""
          ? `Connection failed: ${errorMessage}`
          : `Connection failed (${status}).`;

        log.warn("Connection test failed", { provider, status, },);
      } catch (error) {
        this.apiTestOk = false;
        this.apiTestNotice = "Connection test failed.";
        log.warn("Connection test error", { error: String(error,), },);
      }
    },

    /**
     * @param {Record<string, unknown>} payload
     * @returns {Promise<void>}
     */
    async persistSettings(payload: Record<string, unknown>,) {
      // No account row exists for an anonymous session: localStorage is its
      // only store. Authenticated sessions always write through the account
      // settings API; localStorage stays a device cache for app boot.
      const anonymous = typeof __USER_ID !== "string" || __USER_ID === "";
      const theme = typeof payload.theme === "string" ? payload.theme : null;
      const locale = typeof payload.locale === "string" ? payload.locale : null;

      try {
        if (theme !== null) {
          applyThemePreference(theme,);
          writeLocal("theme-preference", theme,);
        }

        if (locale !== null) {
          applyLocalePin(locale,);
          if (anonymous) { return; }
          if (locale !== UI_LOCALE_AUTO) {
            // Use new i18n API endpoint for locale
            await apiFetch("/api/v1/i18n/locale", {
              method: "PATCH",
              headers: { "Content-Type": "application/json", Accept: "application/json", },
              body: jsonBody({ locale, },),
            },);

            // Reload translations in the app
            const appEl = $<HTMLElement>("[x-data]",);
            if (appEl) {
              const appData: unknown = Alpine.$data(appEl,);
              if (hasSetLocale(appData,)) { appData.setLocale(locale,); }
            }
          }
        }

        if (anonymous) { return; }

        const res = await apiFetch("/api/v1/users/me/settings", {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: jsonBody(payload,),
        },);

        if (res.ok && typeof payload.displayName === "string" && payload.displayName !== "") {
          await apiFetch("/api/v1/users/me", {
            method: "PUT",
            headers: { "Content-Type": "application/json", },
            body: jsonBody({ displayName: payload.displayName, },),
          },);
        }
      } catch (error) {
        log.warn("persistSettings failed", { error: String(error,), },);
      }
    },

    /**
     * @returns {void}
     */
    clearApiKey() {
      this.apiKey = "";
    },

    /**
     * @returns {void}
     */
    onProviderChange() {
      const endpointGroup = $<HTMLElement>("#api-endpoint-group",);
      if (endpointGroup) {
        endpointGroup.style.display = this.provider === "Custom" ? "" : "none";
      }
    },

    /**
     * @returns {void}
     */
    onTempInput() {
      const label = document.querySelector("#temp-value",);
      if (label) { label.textContent = Number(this.temperature,).toFixed(1,); }
    },
  };
}

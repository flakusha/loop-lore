// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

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
    const link = document.querySelector(`#theme-${t.id}`,) as HTMLLinkElement | null;
    if (link) { link.disabled = t.id !== theme; }
  }

  document.body.classList.toggle("theme-no-icons", theme === "no-icons",);
}

/** @param value - Alpine app data from the root `[x-data]` element */
function hasSetLocale(value: unknown,): value is { setLocale: (locale: string,) => void } {
  return typeof value === "object" && value !== null && "setLocale" in value &&
    typeof value.setLocale === "function";
}

/**
 * @returns {Partial<SettingsState> & ThisType<SettingsState>}
 */
export function api(): Partial<SettingsState> & ThisType<SettingsState> {
  return {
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
      try {
        const res = await apiFetch("/api/v1/generation/test-connection", { method: "POST", },);
        if (res.ok) {
          log.info("Connection test succeeded",);
        } else {
          log.warn("Connection test failed",);
        }
      } catch (error) {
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
          localStorage.setItem("theme-preference", theme,);
        }

        if (locale !== null) {
          localStorage.setItem("locale", locale,);
          if (anonymous) { return; }
          // Use new i18n API endpoint for locale
          await apiFetch("/api/v1/i18n/locale", {
            method: "PATCH",
            headers: { "Content-Type": "application/json", Accept: "application/json", },
            body: jsonBody({ locale, },),
          },);

          // Reload translations in the app
          const appEl = document.querySelector("[x-data]",) as HTMLElement | null;
          if (appEl) {
            const appData: unknown = Alpine.$data(appEl,);
            if (hasSetLocale(appData,)) { appData.setLocale(locale,); }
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
      const endpointGroup = document.querySelector("#api-endpoint-group",) as HTMLElement | null;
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

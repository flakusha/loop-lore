// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser-side BYOK store. Uses the same /api/v1/user-api-keys endpoints as
 * the CLI and TUI. The server returns provider names and timestamps only, so
 * the secret never enters page state after the save request finishes.
 */

import { safeResponseJson, } from "../../../utils";
import { getThrownErrorMessage, } from "../../fe-fetch";
import { t, } from "../i18n";
import { jsonBody, } from "../json";
import { log as rootLog, } from "../logger";
import type { ByokKeyRow, SettingsState, } from "./types";

const log = rootLog.child({ module: "settings-byok", },);
const KEYS_URL = "/api/v1/user-api-keys";

/**
 * Show the server's own reason, with its status, when a request fails.
 * @param error - the error the request threw
 * @returns {string}
 */
function errorMessage(error: unknown,): string {
  const status = (error as { status?: number } | null)?.status;
  if (status === undefined) { return t("toasts.networkError",); }

  const reason = getThrownErrorMessage(error, "",);
  if (reason !== "") { return `${reason} (${status})`; }
  return `${t("common.error",)} (${status})`;
}

/**
 * @param payload - GET /providers body
 * @returns {string[]} sorted, de-duplicated provider names
 */
function providerChoices(payload: unknown,): string[] {
  if (payload === null || typeof payload !== "object" || !("providers" in payload)) { return []; }
  const names = payload.providers;
  if (!Array.isArray(names,)) { return []; }
  const cleaned = names.filter((name,): name is string => typeof name === "string" && name.trim() !== "")
    .map((name,) => name.trim());

  return [...new Set(cleaned,),].sort();
}

/**
 * @param payload - GET /user-api-keys body: rows of names and timestamps
 * @returns {ByokKeyRow[]} normalized rows, sorted by provider name
 */
function keyRows(payload: unknown,): ByokKeyRow[] {
  if (!Array.isArray(payload,)) { return []; }
  return payload.flatMap((row,): ByokKeyRow[] => {
    if (row === null || typeof row !== "object") { return []; }
    const rawName = "provider_name" in row ? row.provider_name : "provider" in row ? row.provider : "";
    const name = typeof rawName === "string" ? rawName.trim() : "";
    if (name === "") { return []; }
    const created = "created_at" in row && typeof row.created_at === "string" ? row.created_at : "";
    const updated = "updated_at" in row && typeof row.updated_at === "string" ? row.updated_at : "";
    return [{ provider_name: name, created_at: created, updated_at: updated, },];
  },).sort((a, b,) => a.provider_name.localeCompare(b.provider_name,));
}

/**
 * Per-provider BYOK key store, composed into settingsPage.
 * @returns {Partial<SettingsState> & ThisType<SettingsState>}
 */
export function byok(): Partial<SettingsState> & ThisType<SettingsState> {
  return {
    byokKeys: [],
    byokProviderChoices: [],
    byokProvider: "",
    byokSecret: "",
    byokNotice: "",
    byokError: "",
    byokLoading: false,
    byokSaving: false,
    byokPendingDelete: null,

    /**
     * @returns {Promise<void>}
     */
    async loadByokKeys() {
      this.byokLoading = true;
      this.byokError = "";
      try {
        const res = await apiFetch(KEYS_URL, { headers: { Accept: "application/json", }, },);
        this.byokKeys = keyRows(await safeResponseJson(res,),);
      } catch (error) {
        log.warn("loadByokKeys failed", { error: String(error,), },);
        this.byokError = errorMessage(error,);
      } finally {
        this.byokLoading = false;
      }
    },

    /**
     * Provider names come from the endpoint; free-text is only offered when
     * that endpoint is unavailable, never as a way to bypass it silently.
     * @returns {Promise<void>}
     */
    async loadByokProviderChoices() {
      try {
        const res = await apiFetch(`${KEYS_URL}/providers`, { headers: { Accept: "application/json", }, },);
        this.byokProviderChoices = providerChoices(await safeResponseJson(res,),);
      } catch (error) {
        log.warn("loadByokProviderChoices failed", { error: String(error,), },);
        const status = (error as { status?: number } | null)?.status;
        this.byokNotice = status === 403
          ? t("common.providerListAdminOnly",)
          : t("common.providerListUnavailable",);
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async saveByokKey() {
      const provider = this.byokProvider.trim();
      const secret = this.byokSecret;
      this.byokError = "";
      this.byokNotice = "";
      if (provider === "" || secret.trim() === "") {
        this.byokError = t("common.required",);
        return;
      }

      this.byokSaving = true;
      try {
        await apiFetch(KEYS_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: jsonBody({ name: provider, provider, api_key: secret, },),
        },);

        this.byokNotice = t("common.success",);
        await this.loadByokKeys();
      } catch (error) {
        log.warn("saveByokKey failed", { error: String(error,), },);
        this.byokError = errorMessage(error,);
      } finally {
        this.byokSecret = "";
        this.byokSaving = false;
      }
    },

    /**
     * @param provider
     * @returns {void}
     */
    requestByokDelete(provider: string,) {
      this.byokPendingDelete = provider;
      this.byokError = "";
      this.byokNotice = "";
    },

    /**
     * @returns {void}
     */
    cancelByokDelete() {
      this.byokPendingDelete = null;
    },

    /**
     * @returns {Promise<void>}
     */
    async deleteByokKey() {
      const provider = this.byokPendingDelete;
      if (provider === null || provider === "") { return; }
      this.byokPendingDelete = null;
      this.byokError = "";
      this.byokNotice = "";
      this.byokSaving = true;
      try {
        await apiFetch(`${KEYS_URL}/${encodeURIComponent(provider,)}`, {
          method: "DELETE",
          headers: { Accept: "application/json", },
        },);

        this.byokNotice = t("common.success",);
        await this.loadByokKeys();
      } catch (error) {
        log.warn("deleteByokKey failed", { error: String(error,), },);
        this.byokError = errorMessage(error,);
      } finally {
        this.byokSaving = false;
      }
    },
  };
}

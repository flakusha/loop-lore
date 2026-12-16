// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Alpine state for the per-plugin configuration editor (Admin → Plugins, W07).
 *
 * Talks to the shipped plugin config routes in src/routes/plugins/config.ts:
 *   GET /api/v1/plugins/:name/config — `{config, form}`
 *   PUT /api/v1/plugins/:name/config — replaces the override object with a JSON
 *        object and returns `{config}` (write-only fields redacted).
 */

import { isRecord, safeResponseJson, } from "../../../utils";
import { errorFromResponse, } from "../errors";
import { t, } from "../i18n";
import { jsonBody, } from "../json";
import {
  buildPluginConfigPayload,
  initializePluginConfigValues,
  mapPluginConfigFields,
  type PluginConfigField,
} from "./plugin-config";

/** Alpine state + methods for the plugin configuration editor. */
export interface PluginConfigState {
  editingPluginConfig: string | null;
  loadingPluginConfig: boolean;
  savingPluginConfig: boolean;
  pluginConfigForm: PluginConfigField[];
  pluginConfigValues: Record<string, string>;
  pluginConfigExisting: Record<string, boolean>;
  pluginConfigErrors: Record<string, string>;
  pluginConfigError: string;
  pluginConfigStored: Record<string, unknown>;
  openPluginConfig(name: string,): Promise<void>;
  closePluginConfig(): void;
  setPluginConfigValue(key: string, value: string,): void;
  savePluginConfig(): Promise<void>;
}

export const pluginConfigState: PluginConfigState & ThisType<PluginConfigState> = {
  editingPluginConfig: null,
  loadingPluginConfig: false,
  savingPluginConfig: false,
  pluginConfigForm: [],
  pluginConfigValues: {},
  pluginConfigExisting: {},
  pluginConfigErrors: {},
  pluginConfigError: "",
  pluginConfigStored: {},

  /**
   * Open the editor for a plugin and load its config + form.
   * @param {string} name
   * @returns {Promise<void>}
   */
  async openPluginConfig(name: string,) {
    this.editingPluginConfig = name;
    this.loadingPluginConfig = true;
    this.savingPluginConfig = false;
    this.pluginConfigForm = [];
    this.pluginConfigValues = {};
    this.pluginConfigExisting = {};
    this.pluginConfigErrors = {};
    this.pluginConfigError = "";
    this.pluginConfigStored = {};

    try {
      const res = await apiFetch(`/api/v1/plugins/${name}/config`, {
        headers: { Accept: "application/json", },
        allowNon2xx: true,
      },);

      if (this.editingPluginConfig !== name) { return; }
      if (!res.ok) {
        this.pluginConfigError = await errorFromResponse(res, "admin.pluginConfig.loadFailed",);
        return;
      }

      const parsed = await safeResponseJson(res,);
      if (this.editingPluginConfig !== name) { return; }
      if (!isRecord(parsed,)) { throw new Error("Malformed JSON response",); }
      const config = isRecord(parsed.config,) ? parsed.config : {};
      const fields = mapPluginConfigFields(parsed.form,);
      const initial = initializePluginConfigValues(fields, config,);
      this.pluginConfigForm = fields;
      this.pluginConfigStored = config;
      this.pluginConfigValues = initial.values;
      this.pluginConfigExisting = initial.existing;
    } catch {
      if (this.editingPluginConfig === name) {
        this.pluginConfigError = t("admin.pluginConfig.loadFailed",);
      }
    } finally {
      if (this.editingPluginConfig === name) { this.loadingPluginConfig = false; }
    }
  },

  /** Close the editor and clear all config-editing state. */
  closePluginConfig() {
    this.editingPluginConfig = null;
    this.loadingPluginConfig = false;
    this.savingPluginConfig = false;
    this.pluginConfigForm = [];
    this.pluginConfigValues = {};
    this.pluginConfigExisting = {};
    this.pluginConfigErrors = {};
    this.pluginConfigError = "";
    this.pluginConfigStored = {};
  },

  /**
   * Update one edited field value and clear its inline error.
   * @param {string} key
   * @param {string} value
   */
  setPluginConfigValue(key: string, value: string,) {
    this.pluginConfigValues[key] = value;
    if (this.pluginConfigErrors[key]) {
      const next = { ...this.pluginConfigErrors, };
      delete next[key];
      this.pluginConfigErrors = next;
    }
  },

  /**
   * Validate the form, PUT the override object, and refresh from the response.
   * @returns {Promise<void>}
   */
  async savePluginConfig() {
    const name = this.editingPluginConfig;
    if (!name || this.savingPluginConfig) { return; }

    const built = buildPluginConfigPayload(this.pluginConfigForm, this.pluginConfigStored, this.pluginConfigValues,);
    this.pluginConfigError = "";
    if (!built.ok) {
      this.pluginConfigErrors = built.fieldErrors;
      this.pluginConfigError = built.error ?? "";
      return;
    }

    this.pluginConfigErrors = {};
    this.savingPluginConfig = true;

    try {
      const res = await apiFetch(`/api/v1/plugins/${name}/config`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Accept: "application/json", },
        body: jsonBody(built.payload,),
        allowNon2xx: true,
      },);

      if (this.editingPluginConfig !== name) { return; }
      if (!res.ok) {
        this.pluginConfigError = await errorFromResponse(res, "admin.pluginConfig.saveFailed",);
        if (this.editingPluginConfig === name) {
          showToast("error", this.pluginConfigError,);
        }

        return;
      }

      const parsed = await safeResponseJson(res,);
      if (this.editingPluginConfig !== name) { return; }
      if (!isRecord(parsed,)) { throw new Error("Malformed JSON response",); }
      const config = isRecord(parsed.config,) ? parsed.config : built.payload;
      const initial = initializePluginConfigValues(this.pluginConfigForm, config,);
      this.pluginConfigStored = config;
      this.pluginConfigValues = initial.values;
      this.pluginConfigExisting = initial.existing;
      this.pluginConfigErrors = {};
      this.pluginConfigError = "";
      showToast("success", t("admin.pluginConfig.saved",),);
    } catch {
      if (this.editingPluginConfig === name) {
        this.pluginConfigError = t("toasts.networkError",);
        showToast("error", this.pluginConfigError,);
      }
    } finally {
      if (this.editingPluginConfig === name) { this.savingPluginConfig = false; }
    }
  },
};

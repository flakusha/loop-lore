// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
import { t, } from "../i18n";
import { jsonBody, } from "../json";
import { type PluginConfigState, pluginConfigState, } from "./plugin-config-state";
import { log, } from "./shared";
import type { DiscoverInfo, ModelsState, PluginInfo, } from "./types";

export const pluginState: Partial<ModelsState> & PluginConfigState & ThisType<ModelsState & PluginConfigState> = {
  ...pluginConfigState,
  pluginList: [] as PluginInfo[],
  loadingPlugins: false,
  discoverList: [] as DiscoverInfo[],
  loadingDiscover: false,

  /**
   * @returns {Promise<void>}
   */
  async loadPlugins() {
    this.loadingPlugins = true;
    try {
      const res = await apiFetch("/api/v1/plugins", {
        headers: { Accept: "application/json", },
        allowNon2xx: true,
      },);

      if (res.ok) {
        const parsed2 = await safeResponseJson(res,) as any;
        if (parsed2 === null) { throw new Error("Malformed JSON response",); }
        this.pluginList = parsed2;
      }
    } catch {
      log.warn("Network error loading plugins",);
    } finally {
      this.loadingPlugins = false;
    }
  },
  /**
   * @param {string} name
   * @param {boolean} enable
   * @returns {Promise<void>}
   */
  async togglePlugin(name: string, enable: boolean,) {
    const action = enable ? "enable" : "disable";
    try {
      const res = await apiFetch(`/api/v1/plugins/${name}/${action}`, {
        method: "POST",
        allowNon2xx: true,
      },);

      if (res.ok) {
        showToast("success", t(enable ? "toasts.pluginEnabled" : "toasts.pluginDisabled",),);
        await this.loadPlugins();
      } else {
        const err = await safeResponseJson(res,) as any;
        if (err === null) { throw new Error("Malformed JSON response",); }
        showToast("error", err.error || t("toasts.failed",),);
      }
    } catch {
      showToast("error", t("toasts.networkError",),);
    }
  },
  /**
   * @returns {Promise<void>}
   */
  async loadDiscover() {
    this.loadingDiscover = true;
    try {
      const res = await apiFetch("/api/v1/plugins/discover", {
        headers: { Accept: "application/json", },
        allowNon2xx: true,
      },);

      if (res.ok) {
        const parsed = await safeResponseJson(res,) as any;
        if (parsed === null) { throw new Error("Malformed JSON response",); }
        this.discoverList = parsed;
      }
    } catch {
      log.warn("Network error discovering plugins",);
    } finally {
      this.loadingDiscover = false;
    }
  },
  /**
   * @param {string} name
   * @returns {Promise<void>}
   */
  async installPlugin(name: string,) {
    try {
      const res = await apiFetch("/api/v1/plugins/install", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ name, },),
        allowNon2xx: true,
      },);

      if (!res.ok) {
        const err = await safeResponseJson(res,) as any;
        if (err === null) { throw new Error("Malformed JSON response",); }
        showToast("error", err.error || t("toasts.failed",),);
        return;
      }

      showToast("success", "Plugin installed",);
    } catch {
      showToast("error", t("toasts.networkError",),);
      return;
    }

    await this.loadPlugins();
    await this.loadDiscover();
  },
  /**
   * @param {string} name
   * @returns {Promise<void>}
   */
  async uninstallPlugin(name: string,) {
    if (!confirm(`Uninstall plugin "${name}"? Its approval and config will be deleted.`,)) { return; }
    try {
      const res = await apiFetch(`/api/v1/plugins/${name}`, {
        method: "DELETE",
        allowNon2xx: true,
      },);

      if (!res.ok) {
        const err = await safeResponseJson(res,) as any;
        if (err === null) { throw new Error("Malformed JSON response",); }
        showToast("error", err.error || t("toasts.failed",),);
        return;
      }

      showToast("success", "Plugin uninstalled",);
    } catch {
      showToast("error", t("toasts.networkError",),);
      return;
    }

    await this.loadPlugins();
    await this.loadDiscover();
  },
};

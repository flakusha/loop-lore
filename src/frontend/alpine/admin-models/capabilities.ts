// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { jsonStringifyOr, safeResponseJson, } from "../../../utils";
import { t, } from "../i18n";
import type { ModelCapabilityEntry, ModelsState, } from "./types";

/**
 * Model capabilities registry state — load, display, override, clear.
 */
export const capabilitiesState: Partial<ModelsState> & ThisType<ModelsState> = {
  modelCapabilities: [] as ModelCapabilityEntry[],
  loadingCapabilities: false,
  editingCapability: null as string | null,
  capabilityFilter: "",

  /**
   * @returns {Promise<void>}
   */
  async loadModelCapabilities() {
    this.loadingCapabilities = true;
    try {
      const params = new URLSearchParams();
      if (this.capabilityFilter) { params.set("provider", this.capabilityFilter,); }
      const qs = params.toString();
      const suffix = qs ? `?${qs}` : "";
      const url = `/api/v1/admin/model-capabilities${suffix}`;
      const res = await apiFetch(url, { headers: { Accept: "application/json", }, },);
      if (res.ok) {
        const data = await safeResponseJson(res,) as any;
        if (data === null) { throw new Error("Malformed JSON response",); }
        this.modelCapabilities = data.capabilities || [];
      }
    } catch {
      /* network error — keep stale data */
    } finally {
      this.loadingCapabilities = false;
    }
  },

  /**
   * @param {string} providerId
   * @param {string} modelId
   * @param {Record<string, unknown>} fields
   * @returns {Promise<void>}
   */
  async saveCapabilityOverride(providerId: string, modelId: string, fields: Record<string, unknown>,) {
    try {
      const res = await apiFetch(
        `/api/v1/admin/model-capabilities/${encodeURIComponent(providerId,)}/${encodeURIComponent(modelId,)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: jsonStringifyOr(fields, "{}",),
        },
      );

      if (res.ok) {
        await this.loadModelCapabilities();
        showToast("success", t("toasts.overrideSaved",),);
      } else {
        showToast("error", t("toasts.failed",),);
      }
    } catch {
      showToast("error", t("toasts.networkError",),);
    }
  },

  /**
   * @param {string} providerId
   * @param {string} modelId
   * @returns {Promise<void>}
   */
  async clearCapabilityOverride(providerId: string, modelId: string,) {
    try {
      const res = await apiFetch(
        `/api/v1/admin/model-capabilities/${encodeURIComponent(providerId,)}/${encodeURIComponent(modelId,)}`,
        { method: "DELETE", headers: { Accept: "application/json", }, },
      );

      if (res.ok) {
        await this.loadModelCapabilities();
        showToast("success", t("toasts.overrideCleared",),);
      } else {
        showToast("error", t("toasts.failed",),);
      }
    } catch {
      showToast("error", t("toasts.networkError",),);
    }
  },

  /**
   * @param {number | null} val
   * @returns {string}
   */
  formatCtxWindow(val: number | null,): string {
    if (val === null || val === undefined) { return "-"; }
    if (val >= 1_000_000) { return `${(val / 1_000_000).toFixed(1,)}M`; }
    if (val >= 1000) { return `${Math.round(val / 1000,)}K`; }
    return String(val,);
  },
};

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";

const log = rootLog.child({ module: "admin-health", },);

/**
 * Health panel state and methods for the admin system panel.
 * Extracted from admin-system.ts for the 250L size gate.
 * @returns {{ healthStatus: string; healthUptime: number; healthTimestamp: string; healthProviders: { name: string; status: string; models?: string[] | undefined; latencyMs?: number | undefined; error?: string | undefined; }[]; ... 15 more ...; saveNsfwConfig(): Promise<...>; }}
 */
export function healthPanelMethods() {
  return {
    healthStatus: "unknown",
    healthUptime: 0,
    healthTimestamp: "",
    healthProviders: [] as {
      name: string;
      status: string;
      models?: string[];
      latencyMs?: number;
      error?: string;
    }[],
    loadingHealth: false,
    healthAutoRefresh: false,
    healthRefreshInterval: null as ReturnType<typeof setInterval> | null,
    expandHealthProvider: "",
    // ── AUX generation telemetry (GET /api/v1/admin/telemetry/aux) ──
    auxAggregates: [] as {
      task: string;
      totalCalls: number;
      successCount: number;
      failureCount: number;
      avgLatencyMs: number;
      totalPromptTokens: number;
      totalCompletionTokens: number;
    }[],
    auxEvents: [] as {
      id: string;
      task: string;
      model: string | null;
      provider: string | null;
      latencyMs: number;
      success: boolean;
      promptTokens: number;
      completionTokens: number;
      error: string | null;
      createdAt: string;
    }[],
    auxTotal: 0,
    loadingAuxTelemetry: false,
    nsfwConfig: { allowNsfw: true, nsfwMinAge: 18, },
    loadingNsfw: false,

    /**
     * @returns {Promise<void>}
     */
    async loadHealth() {
      this.loadingHealth = true;
      await this.loadAuxTelemetry();
      try {
        const res = await apiFetch("/api/v1/health", { headers: { Accept: "application/json", }, },);
        if (res.ok) {
          const data = await safeResponseJson(res,) as any;
          if (data === null) { throw new Error("Malformed JSON response",); }
          this.healthStatus = data.status || "unknown";
          this.healthUptime = data.uptime || 0;
          this.healthTimestamp = data.timestamp || "";
          const providers = data.providers || [];
          // Enrich with model details per provider
          for (const p of providers) {
            try {
              const modelsRes = await apiFetch(`/api/v1/admin/providers/${p.name}/models`, {
                headers: { Accept: "application/json", },
              },);

              if (modelsRes.ok) {
                const modelsData = await safeResponseJson(modelsRes,) as any;
                if (modelsData === null) { throw new Error("Malformed JSON response",); }
                p.models = modelsData.models || [];
              }
            } catch {
              /* keep summary only */
            }
          }

          this.healthProviders = providers;
        }
      } catch {
        showToast("error", t("toasts.failedLoadHealth",),);
      } finally {
        this.loadingHealth = false;
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async refreshHealthWithRescan() {
      this.loadingHealth = true;
      try {
        // Trigger a full rescan first
        await apiFetch("/api/v1/admin/providers/rescan", { method: "POST", },);
        // Then load fresh health data
        await this.loadHealth();
        showToast("success", "Health data refreshed",);
      } catch {
        showToast("error", t("toasts.failedLoadHealth",),);
        this.loadingHealth = false;
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async loadAuxTelemetry() {
      this.loadingAuxTelemetry = true;
      try {
        const res = await apiFetch("/api/v1/admin/telemetry/aux?limit=50", {
          headers: { Accept: "application/json", },
        },);

        if (res.ok) {
          const data = await safeResponseJson(res,) as any;
          if (data === null) { throw new Error("Malformed JSON response",); }
          this.auxAggregates = data.aggregates || [];
          this.auxEvents = data.events || [];
          this.auxTotal = data.total || 0;
        }
      } catch {
        log.warn("Failed to load AUX telemetry",);
      } finally {
        this.loadingAuxTelemetry = false;
      }
    },

    /**
     * @returns {void}
     */
    toggleHealthAutoRefresh() {
      this.healthAutoRefresh = !this.healthAutoRefresh;
      if (this.healthAutoRefresh) {
        this.healthRefreshInterval = setInterval(() => {
          this.loadHealth();
        }, 10_000,); // 10 seconds
      } else if (this.healthRefreshInterval) {
        clearInterval(this.healthRefreshInterval,);
        this.healthRefreshInterval = null;
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async loadNsfwConfig() {
      this.loadingNsfw = true;
      try {
        const res = await apiFetch("/api/v1/admin/nsfw", { headers: { Accept: "application/json", }, },);
        if (res.ok) {
          const parsedJson: unknown = await safeResponseJson(res,);
          if (parsedJson === null) { throw new Error("Malformed JSON response",); }
          this.nsfwConfig = parsedJson as any;
        }
      } catch {
        log.warn("Failed to load NSFW config",);
      } finally {
        this.loadingNsfw = false;
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async saveNsfwConfig() {
      try {
        const res = await apiFetch("/api/v1/admin/nsfw", {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody(this.nsfwConfig,),
        },);

        if (res.ok) {
          showToast("success", t("toasts.nsfwPolicySaved",),);
        } else {
          const err = await safeResponseJson(res,) as any;
          if (err === null) { throw new Error("Malformed JSON response",); }
          showToast("error", err.message || t("toasts.failed",),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }
    },
  };
}

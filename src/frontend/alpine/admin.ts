// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Admin Page component (admin.html) — orchestrator ──────────

import { safeResponseJson, } from "../../utils";
import { adminAnalytics, } from "./admin-analytics";
import { adminAnalyticsComparisons, } from "./admin-analytics-comparisons";
import { adminApprovals, } from "./admin-approvals";
import { adminAssetReviews, } from "./admin-asset-reviews";
import { adminAudit, } from "./admin-audit";
import { adminChats, } from "./admin-chats";
import { adminClassifierVocab, } from "./admin-classifier-vocab";
import { adminCron, } from "./admin-cron";
import { adminFederation, } from "./admin-federation";
import { adminGenerationPause, } from "./admin-generation-pause";
import { adminHarness, } from "./admin-harness";
import { adminKnowledgeGraph, } from "./admin-knowledge-graph";
import { adminLora, } from "./admin-lora";
import { adminModels, } from "./admin-models";
import { createProviderWizard, } from "./admin-provider-wizard";
import { adminReview, } from "./admin-review";
import { adminSystem, } from "./admin-system";
import { adminTemplates, } from "./admin-templates";
import { adminUsers, } from "./admin-users";
import { adminWorkflows, } from "./admin-workflows";
import { adminWorldEvents, } from "./admin-world-events";
import { adminWorlds, } from "./admin-worlds";
import { formatDisplayDate, } from "./chat-utils/time";
import { apiFetch, } from "./htmx";
import { log as rootLog, } from "./logger";

const log = rootLog.child({ module: "admin", },);

// Fallback: expose showTab on globalThis so Alpine expressions don't
// throw ReferenceError when initTree fails silently on HTMX swaps.
const adminGlobals = globalThis as { showTab?: (tab: string,) => void; adminPage?: () => any };
adminGlobals.showTab = function(tab: string,) {
  log.warn("showTab called outside Alpine scope — initTree may have failed", { tab, },);
};

adminGlobals.adminPage = function() {
  return {
    // ── Shared state ────────────────────────────────────
    activeTab: "overview",
    tabsLoaded: {} as Record<string, boolean>,
    pageSize: 20,

    // Overview
    stats: {
      users: 0,
      chats: 0,
      messages: 0,
      characters: 0,
      assets: 0,
      worlds: 0,
      deltas: { users: 0, chats: 0, worlds: 0, assets: 0, },
    },
    recentEntries: [] as {
      id: string;
      level: number;
      message: string;
      module: string | null;
      event_type: string | null;
      entity_type: string | null;
      entity_id: string | null;
      created_at: string;
    }[],
    overviewActivityFilter: "",
    overviewActivityType: "",
    _overviewPollTimer: null as ReturnType<typeof setInterval> | null,

    // ── Tab state + methods ─────────────────────────────
    ...adminUsers,
    ...adminWorlds,
    ...adminChats,
    ...adminAudit,
    ...adminHarness,
    ...adminWorldEvents,
    ...adminModels,
    ...adminLora,
    ...adminReview,
    ...adminAssetReviews,
    ...adminApprovals,
    ...adminSystem,
    ...adminGenerationPause,
    ...adminCron,
    ...adminClassifierVocab,
    ...adminTemplates,
    ...adminWorkflows,
    ...adminAnalytics,
    ...adminAnalyticsComparisons,
    ...adminKnowledgeGraph,
    ...adminFederation,
    ...createProviderWizard(),

    // ── Lifecycle ───────────────────────────────────────
    /**
     * @returns {Promise<void>}
     */
    async init() {
      const hashTab = globalThis.location?.hash?.slice(1,);
      if (hashTab === "harness" || hashTab === "harnessQueue") { this.showTab(hashTab,); }
      await this.loadOverview();
      this._overviewPollTimer = setInterval(() => {
        this.loadOverview();
      }, 30_000,);
    },

    /**
     * @returns {void}
     */
    destroy() {
      this.destroyFederation();

      if (this.healthRefreshInterval) {
        clearInterval(this.healthRefreshInterval,);
        this.healthRefreshInterval = null;
        this.healthAutoRefresh = false;
      }

      if (!this._overviewPollTimer) { return; }
      clearInterval(this._overviewPollTimer,);
      this._overviewPollTimer = null;
    },

    /**
     * @param {string} tab
     * @returns {void}
     */
    showTab(tab: string,) {
      this.activeTab = tab;
      if (this.tabsLoaded[tab]) { return; }
      this.tabsLoaded[tab] = true;
      switch (tab) {
        case "overview": {
          this.loadOverview();
          break;
        }

        case "users": {
          this.loadUsers();
          break;
        }

        case "worlds": {
          this.loadWorlds();
          break;
        }

        case "chats": {
          this.loadChats();
          break;
        }

        case "audit": {
          this.loadAudit();
          break;
        }

        case "worldEvents": {
          this.loadWorldEvents();
          break;
        }

        case "models": {
          this.loadModels();
          this.loadModelRoles();
          this.loadSdStatus();
          this.loadSdConfig();
          this.loadModelCapabilities();
          this.loadRankingOverrides();
          this.loadComparisonHistory();
          this.loadModelNews();
          break;
        }

        case "localModels": {
          this.loadSdCppDiscovery();
          this.loadComfyDiscovery();
          break;
        }

        case "lora": {
          this.loadLora();
          break;
        }

        case "review": {
          this.loadReview();
          this.loadApprovals();
          this.loadAssetReviews();
          break;
        }

        case "templates": {
          this.loadTemplates();
          break;
        }

        case "workflows": {
          this.loadWorkflows();
          break;
        }

        case "plugins": {
          this.loadPlugins();
          this.loadDiscover();
          break;
        }

        case "system": {
          this.loadGenerationPause();
          this.loadSystemConfig();
          this.loadNsfwConfig();
          this.loadClassifierVocab();
          this.loadCronJobs();
          break;
        }

        case "analytics": {
          this.loadAnalytics();
          this.loadComparisons();
          this.loadKnowledgeGraph();
          break;
        }

        case "health": {
          this.loadHealth();
          break;
        }

        case "harness": {
          this.loadHarness();
          break;
        }

        case "federation": {
          this.loadFederation();
          this.loadFederationMatrix();
          break;
        }
      }
    },

    /**
     * @param {string | null} iso
     * @returns {string}
     */
    formatDate(iso: string | null,): string {
      if (!iso) { return "-"; }
      return formatDisplayDate(iso, "date",);
    },

    /**
     * @param {string} key
     * @returns {string}
     */
    displayKey(key: string,): string {
      return key.replaceAll("_", " ",).replaceAll(/\b\w/g, (c,) => c.toUpperCase(),);
    },

    // ── Overview ────────────────────────────────────────
    /**
     * @throws {Error}
     * @returns {Promise<void>}
     */
    async loadOverview() {
      try {
        const params = new URLSearchParams({ page: "1", pageSize: "20", },);
        if (this.overviewActivityFilter) { params.set("q", this.overviewActivityFilter,); }
        if (this.overviewActivityType) { params.set("event_type", this.overviewActivityType,); }
        const [statsRes, auditRes,] = await Promise.allSettled([
          apiFetch("/api/v1/admin/stats", { headers: { Accept: "application/json", }, },),
          apiFetch(`/api/v1/admin/audit?${params.toString()}`, { headers: { Accept: "application/json", }, },),
        ],);

        if (statsRes.status !== "fulfilled" || auditRes.status !== "fulfilled") {
          throw new Error("admin overview load failed",);
        }

        if (statsRes.value.ok) {
          const stats = await safeResponseJson(statsRes.value,) as Record<string, any>;
          if (stats === null) {
            throw new Error("Malformed JSON response",);
          }

          this.stats = stats as {
            users: number;
            chats: number;
            messages: number;
            characters: number;
            assets: number;
            worlds: number;
            deltas: { users: number; chats: number; worlds: number; assets: number };
          };
        }

        if (auditRes.value.ok) {
          const d = await safeResponseJson(auditRes.value,) as Record<string, any>;
          if (d === null) {
            throw new Error("Malformed JSON response",);
          }

          this.recentEntries = (d.data || []).slice(0, 20,);
        }
      } catch {
        /* ignore */
      }
    },

    /**
     * @param {string} tab
     * @returns {void}
     */
    goToSection(tab: string,) {
      this.showTab(tab,);
    },
  };
};

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 370

// ── Admin analytics tab (admin.html) — FEAT-059 dashboard charts ──

import { escapeHtml, } from "../html-escape";
import {
  projectFinishReasons,
  projectQualityModels,
  projectQualityTrend,
  type QualityModelRow,
  type QualityResponse,
  type QualityTotals,
  type QualityTrendRow,
} from "./admin-analytics-quality";
import { t, } from "./i18n";

import { safeResponseJson, } from "../../utils";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 370
// ── Admin analytics tab (admin.html) — FEAT-059 dashboard charts ──

interface ConversationOverview {
  totalMessages: number;
  totalTokens: number;
  tokensByRole?: { user?: number; assistant?: number; system?: number };
  averageSessionLength: number;
  totalGenerations: number;
  avgLatencyMs: number;
  latencyBuckets?: { label: string; count: number }[];
  costEstimate: number;
  topChats: { id: string; name: string; totalMessages: number; totalTokens: number }[];
}

/** One generation event-type row from `/telemetry/analytics/models`. */
interface ModelEventRow {
  event_type: string;
  count: number;
}

interface CharacterStat {
  id: string;
  name: string;
  totalMessages: number;
  totalTokens: number;
  avgResponseLength: number;
  tokensPerMessage: number;
}

/** One (model, provider) rollup row from `/telemetry/analytics/llm-usage`. */
export interface LlmUsageRollupRow {
  model: string;
  provider: string;
  calls: number;
  successes: number;
  failures: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedInputTokens: number;
  cacheCreationInputTokens: number;
  tokenEvents: number;
  avgLatencyMs: number;
  latencyEvents: number;
  costStatus: "missing";
}

/** Aggregate characteristic row consumed by the grading panel. */
interface GradingCharacteristicRow {
  provider: string;
  model: string;
  verdict: string;
  confidence: number | null;
}

/** Aggregate decision row derived from the catalog verdict/confidence. */
interface GradingDecisionRow {
  provider: string;
  model: string;
  decision: string;
  characteristics: number;
  avgConfidence: number | null;
  sampleCount: number | null;
}

/** Rendered cell: missing values are "unknown", never zero. */
function cell(value: string | number | null,): string {
  return escapeHtml(value === null || value === "" ? "unknown" : String(value,),);
}

/**
 * Escape-safe grading + LLM usage markup for the existing Analytics tab.
 * @param opts - current aggregate state
 * @returns HTML using the repo's admin stat-card/admin-table classes
 */
export function renderGradingAnalyticsPanel(opts: {
  characteristics: GradingCharacteristicRow[];
  decisions: GradingDecisionRow[];
  llmUsage: LlmUsageRollupRow[];
  truncated: boolean;
},): string {
  const good = opts.characteristics.filter((r,) => r.verdict === "good").length;
  const unknown = opts.characteristics.filter((r,) => r.confidence === null).length;
  const calls = opts.llmUsage.reduce((sum, r,) => sum + r.calls, 0,);
  const cards = `
    <div class="admin-stat-card"><div class="admin-stat-value">${
    cell(good,)
  }</div><div class="admin-stat-label">Good verdicts</div></div>
    <div class="admin-stat-card"><div class="admin-stat-value">${
    cell(unknown,)
  }</div><div class="admin-stat-label">Unknown confidence</div></div>
    <div class="admin-stat-card"><div class="admin-stat-value">${
    cell(calls,)
  }</div><div class="admin-stat-label">LLM calls</div></div>`;

  const decisions = opts.decisions.length === 0
    ? '<div class="empty-state">No grading decisions recorded</div>'
    : `<table class="admin-table" data-testid="analytics-grading-decisions">
        <thead><tr><th>Model</th><th>Provider</th><th>Decision</th><th>Rows</th><th>Confidence</th><th>Samples</th></tr></thead>
        <tbody>${
      opts.decisions.slice(0, 20,).map((r,) =>
        `<tr><td>${cell(r.model,)}</td><td>${cell(r.provider,)}</td><td>${cell(r.decision,)}</td>` +
        `<td>${cell(r.characteristics,)}</td><td>${cell(r.avgConfidence,)}</td>` +
        `<td>${cell(r.sampleCount,)}</td></tr>`
      ).join("",)
    }</tbody></table>`;

  const usage = opts.llmUsage.length === 0
    ? '<div class="empty-state">No LLM usage recorded</div>'
    : `<table class="admin-table" data-testid="analytics-llm-usage-grading">
        <thead><tr><th>Model</th><th>Provider</th><th>Calls</th><th>Avg ms</th><th>Cost</th></tr></thead>
        <tbody>${
      opts.llmUsage.slice(0, 10,).map((r,) =>
        `<tr><td>${cell(r.model,)}</td><td>${cell(r.provider,)}</td><td>${cell(r.calls,)}</td>` +
        `<td>${r.latencyEvents > 0 ? cell(r.avgLatencyMs,) : "unknown"}</td>` +
        `<td>${cell(r.costStatus,)}</td></tr>`
      ).join("",)
    }</tbody></table>`;

  const partial = opts.truncated ? '<p style="font-size: 12px">(partial: scan cap reached)</p>' : "";
  return `<div style="padding: var(--space-6)">
    <h3 style="font-size: 16px; font-weight: 600">Shadow grading</h3>
    <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: var(--space-4); margin-bottom: var(--space-6)">${cards}</div>
    ${partial}${decisions}
    <h3 style="font-size: 14px; font-weight: 600; margin-top: var(--space-6)">LLM usage by model × provider</h3>
    ${usage}
  </div>`;
}

const ROLE_COLORS = { user: "#4f46e5", assistant: "#059669", system: "#d97706", } as const;

/** Analytics state + loaders for the admin page. */
export const adminAnalytics = {
  analyticsSummary: { total: 0, distinct_sessions: 0, distinct_users: 0, },
  dailyStats: [] as { count: number; active_users: number; date: string }[],
  errorEvents: [] as { event_type: string; source: string; created_at: string; occurrences: number }[],
  analyticsModelEvents: [] as ModelEventRow[],
  conversationOverview: {
    totalMessages: 0,
    totalTokens: 0,
    tokensByRole: { user: 0, assistant: 0, system: 0, },
    averageSessionLength: 0,
    totalGenerations: 0,
    avgLatencyMs: 0,
    latencyBuckets: [] as { label: string; count: number }[],
    costEstimate: 0,
    topChats: [] as { id: string; name: string; totalMessages: number; totalTokens: number }[],
  } as ConversationOverview,
  analyticsCharacters: [] as CharacterStat[],
  analyticsDailyBars: [] as { date: string; count: number; pct: number }[],
  analyticsLatencyBars: [] as { label: string; count: number; pct: number }[],
  analyticsRoleSegments: [] as { role: string; label: string; tokens: number; color: string; pct: number }[],
  analyticsQualityTotals: null as QualityTotals | null,
  analyticsQualityTrend:
    [] as (QualityTrendRow & { latencyPct: number; tokensPerSecondPct: number; repetitionPct: number })[],
  analyticsQualityModels: [] as (QualityModelRow & { latencyPct: number; tokensPerSecondPct: number })[],
  analyticsQualityFinishReasons: [] as { reason: string; count: number; pct: number }[],
  analyticsLlmUsage: [] as LlmUsageRollupRow[],
  analyticsLlmUsageTruncated: false,
  gradingCharacteristics: [] as GradingCharacteristicRow[],
  gradingDecisions: [] as GradingDecisionRow[],
  gradingTruncated: false,
  loadingAnalytics: false,
  purgingAnalytics: false,

  async loadAnalytics() {
    this.loadingAnalytics = true;
    try {
      const [summaryRes, dailyRes, errorsRes, conversationRes, charactersRes, qualityRes, modelsRes, llmUsageRes,] =
        await Promise
          .allSettled([
            apiFetch("/api/v1/telemetry/analytics/summary", { headers: { Accept: "application/json", }, },),
            apiFetch("/api/v1/telemetry/analytics/daily?limit=30", { headers: { Accept: "application/json", }, },),
            apiFetch("/api/v1/telemetry/analytics/errors", { headers: { Accept: "application/json", }, },),
            apiFetch("/api/v1/analytics/overview", { headers: { Accept: "application/json", }, },),
            apiFetch("/api/v1/analytics/characters", { headers: { Accept: "application/json", }, },),
            apiFetch("/api/v1/analytics/quality", { headers: { Accept: "application/json", }, },),
            apiFetch("/api/v1/telemetry/analytics/models", { headers: { Accept: "application/json", }, },),
            apiFetch("/api/v1/telemetry/analytics/llm-usage", { headers: { Accept: "application/json", }, },),
          ],);

      if (
        summaryRes.status !== "fulfilled" || dailyRes.status !== "fulfilled" || errorsRes.status !== "fulfilled" ||
        conversationRes.status !== "fulfilled" || charactersRes.status !== "fulfilled"
      ) {
        throw new Error("analytics load failed",);
      }

      if (summaryRes.value.ok) {
        const summary = await safeResponseJson(summaryRes.value,);
        if (summary === null) {
          throw new Error("Malformed JSON response",);
        }

        this.analyticsSummary = summary as { total: number; distinct_sessions: number; distinct_users: number };
      }

      if (dailyRes.value.ok) {
        const daily = await safeResponseJson(dailyRes.value,);
        if (daily === null) {
          throw new Error("Malformed JSON response",);
        }

        this.dailyStats = Array.isArray(daily,) ? daily : [];
      }

      if (errorsRes.value.ok) {
        const errors = await safeResponseJson(errorsRes.value,);
        if (errors === null) {
          throw new Error("Malformed JSON response",);
        }

        this.errorEvents = Array.isArray(errors,) ? errors : [];
      }

      if (conversationRes.value.ok) {
        const overview = await safeResponseJson(conversationRes.value,) as ConversationOverview;
        if (overview === null) {
          throw new Error("Malformed JSON response",);
        }

        this.conversationOverview = overview;
        const roles = {
          user: overview.tokensByRole?.user ?? 0,
          assistant: overview.tokensByRole?.assistant ?? 0,
          system: overview.tokensByRole?.system ?? 0,
        };

        const roleTotal = roles.user + roles.assistant + roles.system;
        this.analyticsRoleSegments = [
          { role: "user", label: t("admin.roleUser",), tokens: roles.user, color: ROLE_COLORS.user, },
          {
            role: "assistant",
            label: t("admin.roleAssistant",),
            tokens: roles.assistant,
            color: ROLE_COLORS.assistant,
          },
          { role: "system", label: t("admin.roleSystem",), tokens: roles.system, color: ROLE_COLORS.system, },
        ].map((seg,) => ({ ...seg, pct: roleTotal > 0 ? Math.round(seg.tokens / roleTotal * 100,) : 0, }));

        const maxDaily = Math.max(1, ...this.dailyStats.map((d,) => d?.count ?? 0),);
        this.analyticsDailyBars = this.dailyStats.map((d,) => ({
          date: d?.date ?? "",
          count: d?.count ?? 0,
          pct: Math.round((d?.count ?? 0) / maxDaily * 100,),
        }));

        const buckets = Array.isArray(overview.latencyBuckets,) ? overview.latencyBuckets : [];
        const maxLatency = Math.max(1, ...buckets.map((b,) => b?.count ?? 0),);
        this.analyticsLatencyBars = buckets.map((b,) => ({
          label: b?.label ?? "",
          count: b?.count ?? 0,
          pct: Math.round((b?.count ?? 0) / maxLatency * 100,),
        }));
      }

      if (charactersRes.value.ok) {
        const chars = await safeResponseJson(charactersRes.value,) as { characters?: CharacterStat[] };
        if (chars === null) {
          throw new Error("Malformed JSON response",);
        }

        this.analyticsCharacters = Array.isArray(chars?.characters,) ? chars.characters : [];
      }

      // Quality metrics are optional: a failure here must not break the panel or toast.
      // Reset first so a failed refresh never leaves stale numbers on screen.
      this.analyticsQualityTotals = null;
      this.analyticsQualityTrend = [];
      this.analyticsQualityModels = [];
      this.analyticsQualityFinishReasons = [];
      if (qualityRes.status === "fulfilled" && qualityRes.value.ok) {
        try {
          const quality = await safeResponseJson(qualityRes.value,) as QualityResponse;
          if (quality === null) {
            throw new Error("Malformed JSON response",);
          }

          this.analyticsQualityTotals = quality?.totals ?? null;
          this.analyticsQualityTrend = projectQualityTrend(quality?.trend,);
          this.analyticsQualityModels = projectQualityModels(quality?.byModel,);
          this.analyticsQualityFinishReasons = projectFinishReasons(quality?.finishReasons,);
        } catch {
          // Malformed body — leave the quality panel empty instead of toasting.
        }
      }

      // Per-model usage is optional too: reset first, then fill on success.
      this.analyticsModelEvents = [];
      if (modelsRes.status === "fulfilled" && modelsRes.value.ok) {
        try {
          const rows = await safeResponseJson(modelsRes.value,);
          if (rows === null) {
            throw new Error("Malformed JSON response",);
          }

          this.analyticsModelEvents = Array.isArray(rows,) ? rows : [];
        } catch {
          // Malformed body — leave the panel empty instead of toasting.
        }
      }

      // The llm-usage rollup is optional the same way: a failure leaves the
      // widget empty instead of breaking the panel or toasting.
      this.analyticsLlmUsage = [];
      this.analyticsLlmUsageTruncated = false;
      if (llmUsageRes.status === "fulfilled" && llmUsageRes.value.ok) {
        try {
          const body = await safeResponseJson(llmUsageRes.value,) as {
            rollups?: LlmUsageRollupRow[];
            truncated?: boolean;
          };

          if (body === null) {
            throw new Error("Malformed JSON response",);
          }

          this.analyticsLlmUsage = Array.isArray(body?.rollups,) ? body.rollups : [];
          this.analyticsLlmUsageTruncated = body?.truncated === true;
        } catch {
          // Malformed body — leave the widget empty instead of toasting.
        }
      }

      await this.loadGrading();
    } catch {
      showToast("error", t("toasts.failedLoadAnalytics",),);
    } finally {
      this.loadingAnalytics = false;
    }
  },

  /**
   * Load the two aggregate grading cuts. Each failure leaves its own panel
   * empty; a failed refresh never leaves stale rows on screen.
   * @returns {Promise<void>}
   */
  async loadGrading() {
    this.gradingCharacteristics = [];
    this.gradingDecisions = [];
    this.gradingTruncated = false;
    const paths = ["/api/v1/admin/grading/characteristics", "/api/v1/admin/grading/decisions",];
    const responses = await Promise.allSettled(
      paths.map((path,) => apiFetch(path, { headers: { Accept: "application/json", }, },)),
    );

    const characteristics = responses[0];
    if (characteristics?.status === "fulfilled" && characteristics.value.ok) {
      try {
        const body = await characteristics.value.json() as {
          rows?: GradingCharacteristicRow[];
          truncated?: boolean;
        };

        this.gradingCharacteristics = Array.isArray(body?.rows,) ? body.rows : [];
        this.gradingTruncated = body?.truncated === true;
      } catch {
        // Malformed body — leave the panel empty instead of toasting.
      }
    }

    const decisions = responses[1];
    if (decisions?.status === "fulfilled" && decisions.value.ok) {
      try {
        const body = await decisions.value.json() as { rows?: GradingDecisionRow[] };
        this.gradingDecisions = Array.isArray(body?.rows,) ? body.rows : [];
      } catch {
        // Malformed body — leave the panel empty instead of toasting.
      }
    }
  },

  /** @returns {string} escaped markup for the Analytics grading panel */
  gradingAnalyticsMarkup(): string {
    return renderGradingAnalyticsPanel({
      characteristics: this.gradingCharacteristics,
      decisions: this.gradingDecisions,
      llmUsage: this.analyticsLlmUsage,
      truncated: this.gradingTruncated,
    },);
  },

  async purgeAnalytics() {
    if (this.purgingAnalytics) { return; }
    this.purgingAnalytics = true;
    try {
      const res = await apiFetch("/api/v1/telemetry/analytics/purge?days=90&confirm=PURGE", { method: "DELETE", },);
      if (res.ok) {
        showToast("success", t("toasts.telemetryPurged",),);
        await this.loadAnalytics();
      } else {
        const err = await safeResponseJson(res,) ?? ({});
        showToast("error", (err as { message?: string })?.message || t("toasts.failed",),);
      }
    } catch {
      showToast("error", t("toasts.networkError",),);
    } finally {
      this.purgingAnalytics = false;
    }
  },
};

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Admin analytics comparisons panel (admin.html) ──

import { safeResponseJson, } from "../../utils";
import { escapeCellOrUnknown, } from "../html-escape";
import { t, } from "./i18n";

/** One aggregate row from `GET /api/v1/analytics/comparisons/leaderboard`. */
export interface ComparisonLeaderboardRow {
  reference_model: string;
  totalComparisons: number | null;
  betterCount: number | null;
  worseCount: number | null;
  sameCount: number | null;
  avgConfidence: number | null;
}

/** One row from `GET /api/v1/analytics/comparisons`. */
export interface ComparisonRow {
  id: string;
  message_id: string;
  user_id: string;
  reference_model: string;
  preference: string;
  confidence: number | null;
  created_at: string;
}

/**
 * Escape-safe model-comparisons markup for the existing Analytics tab.
 * @param opts - current comparison state and optional load error
 * @returns HTML using the repo's admin-table/empty-state classes
 */
export function renderComparisonsAnalyticsPanel(opts: {
  leaderboard: ComparisonLeaderboardRow[];
  comparisons: ComparisonRow[];
  error?: boolean;
},): string {
  const errorBanner = opts.error
    ? `<div class="empty-state" data-testid="analytics-comparisons-error">${
      t("admin.analyticsPanel.comparisonsError",)
    }</div>`
    : "";

  const leaderboard = opts.leaderboard.length === 0
    ? (opts.error ? "" : `<div class="empty-state">${t("admin.analyticsPanel.noLeaderboardRows",)}</div>`)
    : `<table class="admin-table">
        <thead><tr><th>${t("admin.analyticsPanel.thReferenceModel",)}</th><th>${
      t("admin.analyticsPanel.thTotal",)
    }</th><th>${t("admin.analyticsPanel.thBetter",)}</th><th>${t("admin.analyticsPanel.thWorse",)}</th><th>${
      t("admin.analyticsPanel.thSame",)
    }</th><th>${t("admin.analyticsPanel.thAvgConfidence",)}</th></tr></thead>
        <tbody>${
      opts.leaderboard.map((r,) =>
        `<tr><td>${escapeCellOrUnknown(r.reference_model,)}</td><td>${escapeCellOrUnknown(r.totalComparisons,)}</td>` +
        `<td>${escapeCellOrUnknown(r.betterCount,)}</td><td>${escapeCellOrUnknown(r.worseCount,)}</td><td>${
          escapeCellOrUnknown(r.sameCount,)
        }</td>` +
        `<td>${escapeCellOrUnknown(r.avgConfidence,)}</td></tr>`
      ).join("",)
    }</tbody></table>`;

  const comparisons = opts.comparisons.length === 0
    ? (opts.error ? "" : `<div class="empty-state">${t("admin.analyticsPanel.noComparisons",)}</div>`)
    : `<table class="admin-table">
        <thead><tr><th>${t("admin.analyticsPanel.thReferenceModel",)}</th><th>${
      t("admin.analyticsPanel.thPreference",)
    }</th><th>${t("admin.analyticsPanel.thConfidence",)}</th><th>${
      t("admin.analyticsPanel.thCreated",)
    }</th></tr></thead>
        <tbody>${
      opts.comparisons.map((r,) =>
        `<tr><td>${escapeCellOrUnknown(r.reference_model,)}</td><td>${escapeCellOrUnknown(r.preference,)}</td>` +
        `<td>${escapeCellOrUnknown(r.confidence,)}</td><td>${escapeCellOrUnknown(r.created_at,)}</td></tr>`
      ).join("",)
    }</tbody></table>`;

  return `<div style="padding: var(--space-6)">
    <h3 style="font-size: 16px; font-weight: 600">${t("admin.analyticsPanel.comparisonsTitle",)}</h3>
    ${errorBanner}
    <section data-testid="analytics-comparisons-leaderboard">
      <h4 style="font-size: 14px; font-weight: 600; margin-top: var(--space-4)">${
    t("admin.analyticsPanel.leaderboardTitle",)
  }</h4>
      ${leaderboard}
    </section>
    <section data-testid="analytics-comparisons-table">
      <h4 style="font-size: 14px; font-weight: 600; margin-top: var(--space-6)">${
    t("admin.analyticsPanel.comparisonsSectionTitle",)
  }</h4>
      ${comparisons}
    </section>
  </div>`;
}

/** Comparisons state + loader for the admin page. */
export const adminAnalyticsComparisons = {
  comparisonLeaderboard: [] as ComparisonLeaderboardRow[],
  comparisons: [] as ComparisonRow[],
  comparisonsLoading: false,
  comparisonsError: false,

  /**
   * Load both comparison cuts. Each failure leaves its own panel empty; a
   * failed refresh never leaves stale rows on screen.
   * @returns {Promise<void>}
   */
  async loadComparisons() {
    this.comparisonsLoading = true;
    this.comparisonsError = false;
    this.comparisonLeaderboard = [];
    this.comparisons = [];
    try {
      const [leaderboardRes, comparisonsRes,] = await Promise.allSettled([
        apiFetch("/api/v1/analytics/comparisons/leaderboard", { headers: { Accept: "application/json", }, },),
        apiFetch("/api/v1/analytics/comparisons", { headers: { Accept: "application/json", }, },),
      ],);

      let failed = false;

      if (leaderboardRes.status === "fulfilled" && leaderboardRes.value.ok) {
        try {
          const body = await safeResponseJson(leaderboardRes.value,) as { leaderboard?: ComparisonLeaderboardRow[] };
          if (!body || !Array.isArray(body.leaderboard,)) {
            throw new Error("Malformed leaderboard response",);
          }

          this.comparisonLeaderboard = body.leaderboard;
        } catch {
          failed = true;
        }
      } else {
        failed = true;
      }

      if (comparisonsRes.status === "fulfilled" && comparisonsRes.value.ok) {
        try {
          const body = await safeResponseJson(comparisonsRes.value,) as { comparisons?: ComparisonRow[] };
          if (!body || !Array.isArray(body.comparisons,)) {
            throw new Error("Malformed comparisons response",);
          }

          this.comparisons = body.comparisons;
        } catch {
          failed = true;
        }
      } else {
        failed = true;
      }

      this.comparisonsError = failed;
    } catch {
      this.comparisonsError = true;
    } finally {
      this.comparisonsLoading = false;
    }
  },

  /** @returns {string} escaped markup for the Analytics comparisons panel */
  comparisonsAnalyticsMarkup(): string {
    return renderComparisonsAnalyticsPanel({
      leaderboard: this.comparisonLeaderboard,
      comparisons: this.comparisons,
      error: this.comparisonsError,
    },);
  },
};

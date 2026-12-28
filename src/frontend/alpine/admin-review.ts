// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Admin Review tab (admin.html) — content flag review queue ──

import { safeResponseJson, } from "../../utils";
import { t, } from "./i18n";
import { jsonBody, } from "./json";

interface FlagRow {
  id: string;
  reporterId: string;
  contentType: string;
  contentId: string;
  chatId: string | null;
  worldId: string | null;
  flagReason: string;
  description: string | null;
  status: string;
  resolution: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export const adminReview = {
  reviewFlags: [] as FlagRow[],
  reviewTotal: 0,
  reviewStatus: "pending",
  reviewStats: {
    pending: 0,
    total: 0,
    dismissed: 0,
    resolved: 0,
    falsePositiveRate: 0,
    daily: [] as { date: string; count: number }[],
    topContentTypes: [] as { contentType: string; count: number }[],
  },
  loadingReview: false,
  reviewResolution: {} as Record<string, string>,

  /**
   * @returns {Promise<void>}
   */
  async loadReview() {
    this.loadingReview = true;
    try {
      const [queueRes, statsRes,] = await Promise.allSettled([
        apiFetch(`/api/v1/nsfw/moderation/flags?status=${this.reviewStatus}&limit=50`, {
          headers: { Accept: "application/json", },
        },),
        apiFetch("/api/v1/admin/review/stats", { headers: { Accept: "application/json", }, },),
      ],);

      if (queueRes.status === "fulfilled" && queueRes.value.ok) {
        const d = await safeResponseJson(queueRes.value,) as any;
        if (d === null) { throw new Error("Malformed JSON response",); }
        this.reviewFlags = d.data?.flags || [];
        this.reviewTotal = d.data?.total || 0;
      }

      if (statsRes.status === "fulfilled" && statsRes.value.ok) {
        const parsedJson: unknown = await safeResponseJson(statsRes.value,);
        if (parsedJson === null) { throw new Error("Malformed JSON response",); }
        this.reviewStats = parsedJson as any;
      }
    } catch {
      /* ignore */
    } finally {
      this.loadingReview = false;
    }
  },

  /**
   * @param {string} flagId
   * @param {"resolved" | "dismissed" | "confirmed"} status
   * @returns {Promise<void>}
   */
  async resolveFlag(flagId: string, status: "resolved" | "dismissed" | "confirmed",) {
    try {
      const res = await apiFetch(`/api/v1/nsfw/moderation/flags/${flagId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({
          resolution: this.reviewResolution[flagId] || status,
          status,
        },),
      },);

      if (res.ok) {
        showToast("success", t("toasts.flagResolved",),);
        this.reviewResolution[flagId] = "";
        this.loadReview();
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

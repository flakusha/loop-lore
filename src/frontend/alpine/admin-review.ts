// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Admin Review tab (admin.html) — content flag review queue ──

import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { t, } from "./i18n";
import { jsonBody, } from "./json";

let reviewLoadSeq = 0;

interface ReviewQueueResponse {
  data?: { flags?: FlagRow[]; total?: number };
}

interface ReviewStats {
  pending: number;
  total: number;
  dismissed: number;
  resolved: number;
  falsePositiveRate: number;
  daily: { date: string; count: number }[];
  topContentTypes: { contentType: string; count: number }[];
}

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
  } as ReviewStats,
  loadingReview: false,
  reviewError: "",
  reviewResolution: {} as Record<string, string>,

  /**
   * @returns {Promise<void>}
   */
  async loadReview() {
    const seq = ++reviewLoadSeq;
    this.loadingReview = true;
    this.reviewError = "";
    try {
      const [queueRes, statsRes,] = await Promise.allSettled([
        apiFetch(`/api/v1/nsfw/moderation/flags?status=${this.reviewStatus}&limit=50`, {
          headers: { Accept: "application/json", },
        },),
        apiFetch("/api/v1/admin/review/stats", { headers: { Accept: "application/json", }, },),
      ],);

      if (seq !== reviewLoadSeq) { return; }

      const failures: unknown[] = [];
      if (queueRes.status === "fulfilled") {
        const d = await safeResponseJson(queueRes.value,) as ReviewQueueResponse | null;
        if (d === null) { throw new Error("Malformed JSON response",); }
        if (seq !== reviewLoadSeq) { return; }
        this.reviewFlags = d.data?.flags || [];
        this.reviewTotal = d.data?.total || 0;
      } else {
        failures.push(queueRes.reason,);
      }

      if (statsRes.status === "fulfilled") {
        const parsedJson = await safeResponseJson(statsRes.value,) as ReviewStats | null;
        if (parsedJson === null) { throw new Error("Malformed JSON response",); }
        if (seq !== reviewLoadSeq) { return; }
        this.reviewStats = parsedJson;
      } else {
        failures.push(statsRes.reason,);
      }

      if (failures.length > 0) {
        this.reviewError = getThrownErrorMessage(failures[0], t("errors.loadFailed",),);
      }
    } catch (error) {
      if (seq !== reviewLoadSeq) { return; }
      this.reviewError = getThrownErrorMessage(error, t("errors.loadFailed",),);
    } finally {
      if (seq === reviewLoadSeq) { this.loadingReview = false; }
    }
  },

  /**
   * @param {string} flagId
   * @param {"resolved" | "dismissed" | "confirmed"} status
   * @returns {Promise<void>}
   */
  async resolveFlag(flagId: string, status: "resolved" | "dismissed" | "confirmed",) {
    try {
      await apiFetch(`/api/v1/nsfw/moderation/flags/${flagId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({
          resolution: this.reviewResolution[flagId] || status,
          status,
        },),
      },);

      showToast("success", t("toasts.flagResolved",),);
      this.reviewResolution[flagId] = "";
      this.loadReview();
    } catch (error) {
      showToast("error", getThrownErrorMessage(error, t("toasts.failed",),),);
    }
  },
};

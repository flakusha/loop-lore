// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Admin Review tab (admin.html) — gallery asset moderation queue ──

import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { t, } from "./i18n";
import { jsonBody, } from "./json";

export type AssetReviewState = "none" | "flagged" | "approved" | "rejected";

export interface AssetReviewRow {
  id: string;
  asset_id: string;
  state: AssetReviewState;
  reviewer_id: string | null;
  reason: string | null;
  created_at: string;
  updated_at: string;
}

/** Mirrors the backend queue bounds (`src/routes/asset-reviews.ts`). */
export const ASSET_REVIEW_PAGE_SIZE = 50;
export const ASSET_REVIEW_MAX_LIMIT = 200;
export const ASSET_REVIEW_STATES: readonly AssetReviewState[] = ["none", "flagged", "approved", "rejected",];

let assetReviewsLoadSeq = 0;

/**
 * Encode the queue request, clamping the server's bounding limits.
 * @param filters - current state filter and page window
 * @returns the encoded query string, without a leading `?`
 */
export function assetReviewsQuery(filters: {
  state?: string;
  limit?: number;
  offset?: number;
},): string {
  const params = new URLSearchParams();
  const state = ASSET_REVIEW_STATES.find((candidate,) => candidate === filters.state) ?? "flagged";
  params.set("state", state,);

  const requestedLimit = filters.limit;
  const limit = typeof requestedLimit === "number" && Number.isFinite(requestedLimit,)
    ? Math.min(Math.max(Math.trunc(requestedLimit,), 1,), ASSET_REVIEW_MAX_LIMIT,)
    : ASSET_REVIEW_PAGE_SIZE;

  params.set("limit", String(limit,),);

  const requestedOffset = filters.offset;
  const offset = typeof requestedOffset === "number" && Number.isFinite(requestedOffset,)
    ? Math.max(Math.trunc(requestedOffset,), 0,)
    : 0;

  params.set("offset", String(offset,),);
  return params.toString();
}

/**
 * The message shown for a failed request; 403/400 get localized reasons.
 * @param error - the error the request threw
 * @param fallback - localized fallback when the server carried no message
 * @returns a user-facing message
 */
function assetReviewErrorMessage(error: unknown, fallback: string,): string {
  if (typeof error === "object" && error !== null && "status" in error && typeof error.status === "number") {
    if (error.status === 403) { return t("errors.forbidden",); }
    if (error.status === 400) { return t("errors.badRequest",); }
  }

  return getThrownErrorMessage(error, fallback,);
}

export const adminAssetReviews = {
  assetReviews: [] as AssetReviewRow[],
  assetReviewState: "flagged" as AssetReviewState,
  assetReviewOffset: 0,
  assetReviewLimit: ASSET_REVIEW_PAGE_SIZE,
  loadingAssetReviews: false,
  assetReviewsError: "",
  assetReviewReasons: {} as Record<string, string>,
  assetReviewBusy: {} as Record<string, boolean>,

  /**
   * Load the current bounded page of the moderator queue.
   * Keeps the previous rows visible when the request fails.
   * @returns {Promise<void>}
   */
  async loadAssetReviews(): Promise<void> {
    const seq = ++assetReviewsLoadSeq;
    this.loadingAssetReviews = true;
    this.assetReviewsError = "";
    try {
      const query = assetReviewsQuery({
        state: this.assetReviewState,
        limit: this.assetReviewLimit,
        offset: this.assetReviewOffset,
      },);

      const res = await apiFetch(`/api/v1/admin/asset-reviews?${query}`, {
        headers: { Accept: "application/json", },
      },);

      if (seq !== assetReviewsLoadSeq) { return; }

      const parsed = await safeResponseJson(res,);
      if (parsed === null || !Array.isArray(parsed,)) { throw new Error("Malformed JSON response",); }
      if (seq !== assetReviewsLoadSeq) { return; }
      this.assetReviews = parsed as AssetReviewRow[];
    } catch (error) {
      if (seq !== assetReviewsLoadSeq) { return; }
      this.assetReviewsError = assetReviewErrorMessage(error, t("errors.loadFailed",),);
    } finally {
      if (seq === assetReviewsLoadSeq) { this.loadingAssetReviews = false; }
    }
  },

  /**
   * Switch the state filter and restart from the first page.
   * @param state - selected review state
   * @returns {Promise<void>}
   */
  async setAssetReviewState(state: AssetReviewState,): Promise<void> {
    this.assetReviewState = state;
    this.assetReviewOffset = 0;
    await this.loadAssetReviews();
  },

  /** @returns {boolean} */
  assetReviewHasPrev(): boolean {
    return this.assetReviewOffset > 0;
  },

  /** @returns {boolean} */
  assetReviewHasNext(): boolean {
    return this.assetReviews.length >= this.assetReviewLimit;
  },

  /**
   * Advance one bounded page when the previous page was full.
   * @returns {Promise<void>}
   */
  async nextAssetReviewsPage(): Promise<void> {
    if (!this.assetReviewHasNext()) { return; }
    this.assetReviewOffset += this.assetReviewLimit;
    await this.loadAssetReviews();
  },

  /**
   * Step back one bounded page.
   * @returns {Promise<void>}
   */
  async prevAssetReviewsPage(): Promise<void> {
    if (!this.assetReviewHasPrev()) { return; }
    this.assetReviewOffset = Math.max(0, this.assetReviewOffset - this.assetReviewLimit,);
    await this.loadAssetReviews();
  },

  /**
   * Open the existing asset preview modal for one queue row.
   * @param assetId - the server-returned asset id
   * @returns {Promise<void>}
   */
  async previewAssetReview(assetId: string,): Promise<void> {
    const previewHost = globalThis as unknown as {
      openAssetPreviewById?: (id: string,) => Promise<void> | void;
    };

    if (typeof previewHost.openAssetPreviewById === "function") {
      await previewHost.openAssetPreviewById(assetId,);
    }
  },

  /**
   * POST one approve/reject decision, then reload the queue from the server.
   * @param assetId - the asset being moderated
   * @param action - approve or reject
   * @returns {Promise<void>}
   */
  async decideAssetReview(assetId: string, action: "approve" | "reject",): Promise<void> {
    const reason = (this.assetReviewReasons[assetId] || "").trim();
    if (action === "reject" && !reason) {
      showToast("error", t("admin.assetReviews.reasonRequired",),);
      return;
    }

    if (this.assetReviewBusy[assetId]) { return; }
    this.assetReviewBusy[assetId] = true;
    try {
      await apiFetch(`/api/v1/assets/${encodeURIComponent(assetId,)}/review/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody(reason ? { reason, } : {},),
      },);

      if (action === "approve") {
        showToast("success", t("admin.assetReviews.approvedToast",),);
      } else {
        showToast("success", t("admin.assetReviews.rejectedToast",),);
      }

      this.assetReviewReasons[assetId] = "";
      await this.loadAssetReviews();
    } catch (error) {
      showToast("error", assetReviewErrorMessage(error, t("toasts.failed",),),);
    } finally {
      this.assetReviewBusy[assetId] = false;
    }
  },

  /**
   * @param assetId - the asset being approved
   * @returns {Promise<void>}
   */
  async approveAssetReview(assetId: string,): Promise<void> {
    await this.decideAssetReview(assetId, "approve",);
  },

  /**
   * @param assetId - the asset being rejected
   * @returns {Promise<void>}
   */
  async rejectAssetReview(assetId: string,): Promise<void> {
    await this.decideAssetReview(assetId, "reject",);
  },
};

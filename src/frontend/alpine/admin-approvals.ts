// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Admin Approvals tab (admin.html) — character approval queue ──

import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { showToast, } from "../ui";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, } from "./json";

let approvalsLoadSeq = 0;

interface PendingReviewRow {
  id: string;
  display_name: string;
  owner_id: string | null;
  review_state: string;
  created_at: string;
  avatar_asset_id: string | null;
}

export const adminApprovals = {
  pendingReviews: [] as PendingReviewRow[],
  loadingApprovals: false,
  approvalsError: "",
  rejectionReasons: {} as Record<string, string>,

  /**
   * @returns {Promise<void>}
   */
  async loadApprovals() {
    const seq = ++approvalsLoadSeq;
    this.loadingApprovals = true;
    this.approvalsError = "";
    try {
      const res = await apiFetch("/api/v1/characters/pending-reviews", {
        headers: { Accept: "application/json", },
      },);

      if (seq !== approvalsLoadSeq) { return; }

      const d = await safeResponseJson(res,) as { data?: PendingReviewRow[] } | null;
      if (d === null) { throw new Error("Malformed JSON response",); }
      if (seq !== approvalsLoadSeq) { return; }
      this.pendingReviews = d.data || [];
    } catch (error) {
      if (seq !== approvalsLoadSeq) { return; }
      this.approvalsError = getThrownErrorMessage(error, t("errors.loadFailed",),);
    } finally {
      if (seq === approvalsLoadSeq) { this.loadingApprovals = false; }
    }
  },

  /**
   * @param {string} actorId
   * @returns {Promise<void>}
   */
  async approveCharacter(actorId: string,) {
    try {
      await apiFetch(`/api/v1/characters/${actorId}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({},),
      },);

      showToast("success", t("toasts.characterApproved",),);
      this.rejectionReasons[actorId] = "";
      this.loadApprovals();
    } catch (error) {
      showToast("error", getThrownErrorMessage(error, t("toasts.failed",),),);
    }
  },

  /**
   * @param {string} actorId
   * @param {string} reason
   * @returns {Promise<void>}
   */
  async rejectCharacter(actorId: string, reason: string,) {
    try {
      await apiFetch(`/api/v1/characters/${actorId}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ reason, },),
      },);

      showToast("success", t("toasts.characterRejected",),);
      this.rejectionReasons[actorId] = "";
      this.loadApprovals();
    } catch (error) {
      showToast("error", getThrownErrorMessage(error, t("toasts.failed",),),);
    }
  },
};

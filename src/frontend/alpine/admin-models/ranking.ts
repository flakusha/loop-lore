// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeJsonParse, safeJsonStringify, safeResponseJson, } from "../../../utils";
import { getThrownErrorMessage, } from "../../fe-fetch";
import { t, } from "../i18n";
import { log, } from "./shared";
import type { ModelsState, RankingOverridesDocument, } from "./types";

const OVERRIDES_URL = "/api/v1/admin/model-rankings/overrides";

/**
 * Ranking source/metric kill switches and Auto pins, edited as raw JSON.
 * The server validates the document; the textarea only round-trips it.
 */
export const rankingState: Partial<ModelsState> & ThisType<ModelsState> = {
  rankingOverridesJson: "",
  rankingOverridesError: "",
  rankingSources: [],
  async loadRankingOverrides() {
    try {
      const res = await apiFetch(OVERRIDES_URL, { headers: { Accept: "application/json", }, },);
      if (!res.ok) {
        this.rankingOverridesError = t("admin.modelsPanel.loadFailedStatus", { status: res.status, },);
        return;
      }

      const data = await safeResponseJson(res,) as RankingOverridesDocument | null;
      if (data === null) { throw new Error("Malformed JSON response",); }
      const prettyLoad = safeJsonStringify(data.overrides, 2,);
      if (!prettyLoad.ok) { throw prettyLoad.error; }
      this.rankingOverridesJson = prettyLoad.value;
      this.rankingSources = data.sources ?? [];
      this.rankingOverridesError = "";
    } catch (error) {
      this.rankingOverridesError = error instanceof Error ? error.message : t("admin.modelsPanel.loadFailed",);
      log.warn("Failed to load ranking overrides",);
    }
  },
  async saveRankingOverrides() {
    try {
      const parsedBody = safeJsonParse<unknown>(this.rankingOverridesJson,);
      if (!parsedBody.ok) {
        this.rankingOverridesError = t("errors.invalidInput",);
        return;
      }

      const serializedBody = safeJsonStringify(parsedBody.value,);
      if (!serializedBody.ok) {
        this.rankingOverridesError = t("errors.invalidInput",);
        return;
      }

      const res = await apiFetch(OVERRIDES_URL, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Accept: "application/json", },
        body: serializedBody.value,
      },);

      const data = await safeResponseJson(res,) as RankingOverridesDocument | null;
      if (data !== null) {
        const prettySave = safeJsonStringify(data.overrides, 2,);
        if (!prettySave.ok) { throw prettySave.error; }
        this.rankingOverridesJson = prettySave.value;
      }

      this.rankingOverridesError = "";
    } catch (error) {
      this.rankingOverridesError = getThrownErrorMessage(error, t("toasts.failedSave",),);
    }
  },
};

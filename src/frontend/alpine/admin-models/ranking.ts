// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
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
        this.rankingOverridesError = `Load failed (${res.status})`;
        return;
      }

      const data = await safeResponseJson(res,) as RankingOverridesDocument | null;
      if (data === null) { throw new Error("Malformed JSON response",); }
      this.rankingOverridesJson = JSON.stringify(data.overrides, null, 2,);
      this.rankingSources = data.sources ?? [];
      this.rankingOverridesError = "";
    } catch (error) {
      this.rankingOverridesError = error instanceof Error ? error.message : "Load failed";
      log.warn("Failed to load ranking overrides",);
    }
  },
  async saveRankingOverrides() {
    try {
      const body = JSON.parse(this.rankingOverridesJson,) as unknown;
      const res = await apiFetch(OVERRIDES_URL, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Accept: "application/json", },
        body: JSON.stringify(body,),
      },);
      const data = await safeResponseJson(res,) as (RankingOverridesDocument & { error?: string }) | null;
      if (!res.ok) {
        this.rankingOverridesError = data?.error ?? `Save failed (${res.status})`;
        return;
      }

      if (data !== null) { this.rankingOverridesJson = JSON.stringify(data.overrides, null, 2,); }
      this.rankingOverridesError = "";
    } catch (error) {
      this.rankingOverridesError = error instanceof Error ? error.message : "Invalid JSON";
    }
  },
};

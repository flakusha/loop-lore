// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
import { toNumberOr, } from "../../utils/parse-number";
import { apiFetch, } from "../htmx";
import { jsonBody, } from "../json";

interface ComparisonModel {
  provider: string;
  model: string;
  temperature: string;
  topP: string;
  maxTokens: string;
}
interface ComparisonResult {
  id?: string;
  model: { provider: string; name: string };
  response: string;
  latencyMs: number;
  tokenCount: number;
  cost: number;
  status: string;
  error?: string;
}
interface ComparisonState {
  comparisonPrompt: string;
  comparisonModels: ComparisonModel[];
  comparisonResults: ComparisonResult[];
  comparisonHistory: {
    id: string;
    prompt: string;
    results: unknown;
    ratings: Record<string, unknown>;
    createdAt: string;
  }[];
  comparisonRatings: Record<string, { rating: number; notes: string }>;
  loadingComparisons: boolean;
  addComparisonModel(): void;
  removeComparisonModel(index: number,): void;
  runComparison(): Promise<void>;
  loadComparisonHistory(): Promise<void>;
  rateComparison(resultIndex: number,): Promise<void>;
}

/**
 * Optional numeric input: a value that is not a finite number is omitted so the
 * server default applies, instead of sending `null` and failing validation for
 * the whole comparison batch.
 * @param raw - raw numeric field
 * @returns the parsed number, or undefined when the input is not numeric
 */
function optionalNumber(raw: string,): number | undefined {
  const parsed = toNumberOr(raw, Number.NaN,);
  return Number.isFinite(parsed,) ? parsed : undefined;
}

export const comparisonState: ComparisonState = {
  comparisonPrompt: "",
  comparisonModels: [
    { provider: "", model: "", temperature: "", topP: "", maxTokens: "", },
    { provider: "", model: "", temperature: "", topP: "", maxTokens: "", },
  ] as { provider: string; model: string; temperature: string; topP: string; maxTokens: string }[],
  comparisonResults: [] as ComparisonResult[],
  comparisonHistory: [] as {
    id: string;
    prompt: string;
    results: unknown;
    ratings: Record<string, unknown>;
    createdAt: string;
  }[],
  comparisonRatings: {} as Record<string, { rating: number; notes: string }>,
  loadingComparisons: false,

  /**
   * @returns {void}
   */
  addComparisonModel() {
    this.comparisonModels.push({ provider: "", model: "", temperature: "", topP: "", maxTokens: "", },);
  },
  /**
   * @param {number} index
   * @returns {void}
   */
  removeComparisonModel(index: number,) {
    if (this.comparisonModels.length > 1) { this.comparisonModels.splice(index, 1,); }
  },
  /**
   * @returns {Promise<void>}
   */
  async runComparison() {
    if (this.loadingComparisons) { return; }
    this.loadingComparisons = true;
    try {
      const models = this.comparisonModels.filter((m,) => m.provider && m.model).map((m,) => ({
        provider: m.provider,
        model: m.model,
        temperature: m.temperature ? optionalNumber(m.temperature,) : undefined,
        topP: m.topP ? optionalNumber(m.topP,) : undefined,
        maxTokens: m.maxTokens ? optionalNumber(m.maxTokens,) : undefined,
      }));

      const res = await apiFetch("/api/v1/generation/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ prompt: this.comparisonPrompt, models, },),
      },);

      if (!res.ok) { return; }
      const data = await safeResponseJson(res,) as { id: string; results: ComparisonResult[] };
      if (data === null) {
        throw new Error("Malformed JSON response",);
      }

      this.comparisonResults = data.results.map((result,) => ({
        ...result,
        id: data.id,
      }));

      this.comparisonRatings = {};
      await this.loadComparisonHistory();
    } finally {
      this.loadingComparisons = false;
    }
  },
  /**
   * @returns {Promise<void>}
   */
  async loadComparisonHistory() {
    const res = await apiFetch("/api/v1/comparisons?limit=20", { headers: { Accept: "application/json", }, },);
    if (res.ok) {
      const body = await safeResponseJson(res,) as { comparisons: ComparisonState["comparisonHistory"] };
      if (body === null) {
        throw new Error("Malformed JSON response",);
      }

      this.comparisonHistory = body.comparisons;
    }
  },
  /**
   * @param {number} resultIndex
   * @returns {Promise<void>}
   */
  async rateComparison(resultIndex: number,) {
    const result = this.comparisonResults[resultIndex];
    const rating = this.comparisonRatings["overall"];
    if (!result?.id || !rating) { return; }
    await apiFetch(`/api/v1/comparisons/${result.id}/rating`, {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: jsonBody(rating,),
    },);
  },
};

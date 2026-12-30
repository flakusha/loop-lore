// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { jsonStringifyOr, safeResponseJson, } from "../../../utils";
import { getThrownErrorMessage, } from "../../fe-fetch";
import { t, } from "../i18n";
import { log, } from "./shared";
import type { ModelsState, NewsFamily, WeightChangeStatus, } from "./types";

const NEWS_URL = "/api/v1/admin/model-news";

export const newsState: Partial<ModelsState> & ThisType<ModelsState> = {
  modelNews: [] as NewsFamily[],
  loadingNews: false,
  triageBusyId: "",
  weightChangeStatus: {} as Record<string, WeightChangeStatus>,

  /**
   * Non-dismissed items for a family, capped at the rendered feed slice.
   * @param f
   */
  visibleNewsItems(f: NewsFamily,) {
    const dismissed = f.dismissedIds ?? [];
    return f.items.filter((item,) => !dismissed.includes(item.id,)).slice(0, 5,);
  },
  /**
   * Dismissed items for a family, shown behind the restore toggle.
   * @param f
   */
  dismissedNewsItems(f: NewsFamily,) {
    const dismissed = f.dismissedIds ?? [];
    return f.items.filter((item,) => dismissed.includes(item.id,));
  },
  /**
   * Dismiss or restore one news item. Single in-flight request.
   * @param itemId
   * @param dismissed
   * @returns {Promise<void>}
   */
  async triageNewsItem(itemId: string, dismissed: boolean,) {
    if (this.triageBusyId) { return; }
    this.triageBusyId = itemId;
    try {
      const res = await apiFetch(`${NEWS_URL}/triage`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", },
        body: jsonStringifyOr({ itemId, dismissed, }, "{}",),
      },);

      const data = await safeResponseJson(res,) as { itemId?: string; dismissed?: unknown } | null;
      if (data === null || typeof data.dismissed !== "boolean") {
        throw new Error("Malformed JSON response",);
      }

      const savedId = data.itemId ?? itemId;
      this.modelNews = this.modelNews.map((f,) => ({
        ...f,
        dismissedIds: data.dismissed
          ? [...new Set([...f.dismissedIds ?? [], savedId,],),]
          : (f.dismissedIds ?? []).filter((id,) => id !== savedId),
      }));
    } catch (error) {
      log.warn("Failed to triage model news item",);
      showToast("error", getThrownErrorMessage(error, t("admin.modelsPanel.triageFailed",),),);
    } finally {
      this.triageBusyId = "";
    }
  },
  /**
   * Ask the server whether a model's head commit moved its weights.
   * @param modelId
   * @returns {Promise<void>}
   */
  async checkModelWeightChange(modelId: string,) {
    if (this.weightChangeStatus[modelId] === "checking") { return; }
    this.weightChangeStatus = { ...this.weightChangeStatus, [modelId]: "checking", };
    try {
      const res = await apiFetch(
        `${NEWS_URL}/weight-change/${encodeURIComponent(modelId,)}`,
        { headers: { Accept: "application/json", }, },
      );

      const data = await safeResponseJson(res,) as { weightChange?: unknown } | null;
      if (data === null || typeof data.weightChange !== "boolean") {
        throw new Error("Malformed JSON response",);
      }

      this.weightChangeStatus = {
        ...this.weightChangeStatus,
        [modelId]: data.weightChange ? "changed" : "unchanged",
      };
    } catch {
      log.warn("Failed to check model weight change",);
      this.weightChangeStatus = { ...this.weightChangeStatus, [modelId]: "error", };
    }
  },
  /**
   * Localized label for a weight-change status.
   * @param status
   * @returns {string}
   */
  weightChangeLabel(status: string,) {
    switch (status) {
      case "checking":
        return t("admin.modelsPanel.weightsChecking",);
      case "changed":
        return t("admin.modelsPanel.weightsChanged",);
      case "unchanged":
        return t("admin.modelsPanel.weightsUnchanged",);
      case "error":
        return t("admin.modelsPanel.weightsCheckFailed",);
      default:
        return "";
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async loadModelNews() {
    this.loadingNews = true;
    try {
      const res = await apiFetch("/api/v1/admin/model-news", {
        headers: { Accept: "application/json", },
      },);

      if (res.ok) {
        const data = await safeResponseJson(res,) as any;
        if (data === null) { throw new Error("Malformed JSON response",); }
        this.modelNews = data.families || [];
      }
    } catch {
      log.warn("Network error loading model news",);
    } finally {
      this.loadingNews = false;
    }
  },
  /**
   * @returns {Promise<void>}
   */
  async refreshModelNews() {
    this.loadingNews = true;
    try {
      const res = await apiFetch("/api/v1/admin/model-news/refresh", {
        method: "POST",
        headers: { Accept: "application/json", },
      },);

      if (res.ok) {
        const data = await safeResponseJson(res,) as any;
        if (data === null) { throw new Error("Malformed JSON response",); }
        this.modelNews = data.families || [];
      }
    } catch {
      log.warn("Network error refreshing model news",);
    } finally {
      this.loadingNews = false;
    }
  },
};

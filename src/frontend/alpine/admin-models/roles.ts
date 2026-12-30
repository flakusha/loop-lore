// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
import { getThrownErrorMessage, } from "../../fe-fetch";
import { toNumberOr, } from "../../utils/parse-number";
import { t, } from "../i18n";
import { jsonBody, } from "../json";
import { log, } from "./shared";
import type { ModelInfo, ModelRolesResponse, ModelsState, } from "./types";

/** Display-only role hints derived from provider-reported model metadata. */
export interface ModelRoleHints {
  readonly chat?: true;
  readonly vision?: true;
  readonly embeddings?: true;
  readonly tools?: true;
  readonly contextLength?: number;
}

/**
 * Mirror `honkboxModelRoleHints` on the metadata the admin providers route
 * already returns (`raw.kind`, `modality.input`, `toolCalling`,
 * `contextWindow`). Positive evidence only: unknown/missing fields yield no
 * hint, and hints never alter role resolution or generation dispatch.
 * @param m - candidate model entry
 * @returns the derived display-only hints
 */
export function modelRoleHints(m: ModelInfo | undefined,): ModelRoleHints {
  if (typeof m !== "object" || m === null) { return {}; }
  const raw = m.raw;
  const kind = typeof raw?.kind === "string" ? raw.kind : undefined;
  const contextLength = typeof m.contextWindow === "number"
    ? m.contextWindow
    : typeof raw?.context_length === "number"
    ? raw.context_length
    : undefined;

  return {
    ...(kind === "llm" ? { chat: true as const, } : {}),
    ...(m.modality?.input?.includes("image",) ? { vision: true as const, } : {}),
    ...(kind === "embedding" ? { embeddings: true as const, } : {}),
    ...(m.toolCalling === true ? { tools: true as const, } : {}),
    ...(typeof contextLength === "number" && Number.isFinite(contextLength,) && contextLength > 0
      ? { contextLength, }
      : {}),
  };
}

/**
 * Plain metadata labels for the positive hints of one candidate model.
 * @param m - candidate model entry
 * @returns display labels in a stable order; empty when no hint is supported
 */
export function modelRoleHintLabels(m: ModelInfo | undefined,): string[] {
  const hints = modelRoleHints(m,);
  return [
    ...(hints.chat ? ["chat",] : []),
    ...(hints.embeddings ? ["embeddings",] : []),
    ...(hints.vision ? ["vision",] : []),
    ...(hints.tools ? ["tools",] : []),
    ...(hints.contextLength ? [`${hints.contextLength} ctx`,] : []),
  ];
}

/**
 * A numeric tuning field is either absent (`null` clears the override) or a
 * finite number; anything else is invalid input.
 * @param value - parsed tuning value
 * @returns true when the value may be sent to the API
 */
function isOptionalFinite(value: number | null,): boolean {
  return value === null || Number.isFinite(value,);
}

/**
 * Parse the optional numeric tuning fields of a role override. A value that is
 * not a finite number is rejected: the server reads a missing/`null` number as
 * "clear the override", so garbage would wipe the stored configuration.
 * @param tuning - raw tuning strings
 * @returns the parsed values, or null when a value is not a finite number
 */
function parseRoleTuning(tuning: { temperature: string; maxTokens: string },): {
  temperature: number | null;
  maxTokens: number | null;
} | null {
  const temperature = tuning.temperature === "" ? null : toNumberOr(tuning.temperature, Number.NaN,);
  const maxTokens = tuning.maxTokens === "" ? null : toNumberOr(tuning.maxTokens, Number.NaN,);
  if (!isOptionalFinite(temperature,) || !isOptionalFinite(maxTokens,)) { return null; }
  return { temperature, maxTokens, };
}

export const roleState: Partial<ModelsState> & ThisType<ModelsState> = {
  modelRoleList: [] as { role: string; provider: string; model: string }[],
  roleHintLabels: modelRoleHintLabels,
  overrides: {} as Record<
    string,
    { provider: string; model: string; temperature: number | null; maxTokens: number | null }
  >,
  roleTuning: {} as Record<string, { temperature: string; maxTokens: string }>,
  modelRolesError: "",

  /**
   * @returns {Promise<void>}
   */
  async loadModelRoles() {
    this.modelRolesError = "";
    try {
      const res = await apiFetch("/api/v1/admin/model-roles", { headers: { Accept: "application/json", }, },);
      const data: ModelRolesResponse = await safeResponseJson(res,) as any;
      if (data === null) { throw new Error("Malformed JSON response",); }
      this.overrides = data.overrides || {};
      // Build a stable, fully-populated list so every role has a
      // reactive target for x-model (avoids selects losing/resetting state).
      // Use the server's authoritative validRoles (no server-dep import needed).
      this.modelRoleList = Array.from(data.validRoles || [], (role,) => {
        const found = (data.roles || []).find((r,) => r.role === role);
        return { role, provider: found?.provider ?? "", model: found?.model ?? "", };
      },);

      this.roleTuning = {};
      // Every role row rendered from modelRoleList gets a tuning entry
      // (empty string = inherit) so each x-model binds a valid assignment
      // target — `roleTuning[r.role]?.temperature` would compile to an
      // optional-chain assignment and throw a SyntaxError.
      for (const { role, } of this.modelRoleList) {
        const override = this.overrides[role];
        this.roleTuning[role] = {
          temperature: override?.temperature == null ? "" : String(override.temperature,),
          maxTokens: override?.maxTokens == null ? "" : String(override.maxTokens,),
        };
      }
    } catch (error) {
      log.warn("Failed to load model roles",);
      this.modelRolesError = getThrownErrorMessage(error, t("errors.loadFailed",),);
    }
  },
  /**
   * @param {string} role
   * @returns {void}
   */
  onRoleProviderChange(role: string,) {
    const entry = this.modelRoleList.find((e,) => e.role === role);
    if (entry) { entry.model = ""; }
  },
  /**
   * @param {string} role
   * @returns {Promise<void>}
   */
  async saveModelRole(role: string,) {
    const entry = this.modelRoleList.find((e,) => e.role === role);
    if (!entry?.provider || !entry.model) { return; }
    const { provider, model, } = entry;
    const tuning = this.roleTuning[role] || { temperature: "", maxTokens: "", };
    try {
      const body: Record<string, unknown> = { provider, model, };
      const parsed = parseRoleTuning(tuning,);
      if (!parsed) {
        showToast("error", t("errors.invalidInput",),);
        return;
      }

      body.temperature = parsed.temperature;
      body.maxTokens = parsed.maxTokens;

      const res = await apiFetch(`/api/v1/admin/model-roles/${role}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: jsonBody(body,),
      },);

      if (res.ok) {
        showToast("success", t("toasts.roleUpdatedFor", { role, },),);
        await this.loadModelRoles();
      } else {
        const err = await safeResponseJson(res,) as any;
        if (err === null) { throw new Error("Malformed JSON response",); }
        showToast("error", err.error || t("toasts.failed",),);
      }
    } catch {
      showToast("error", t("toasts.networkError",),);
    }
  },
  /**
   * @param {string} role
   * @returns {Promise<void>}
   */
  async clearModelRole(role: string,) {
    try {
      const res = await apiFetch(`/api/v1/admin/model-roles/${role}`, { method: "DELETE", },);
      if (res.ok) {
        showToast("success", t("toasts.roleClearedFor", { role, },),);
        await this.loadModelRoles();
      } else {
        const err = await safeResponseJson(res,) as any;
        if (err === null) { throw new Error("Malformed JSON response",); }
        showToast("error", err.error || t("toasts.failed",),);
      }
    } catch {
      showToast("error", t("toasts.networkError",),);
    }
  },
};

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 325
// Measured 325 code lines (2026-12-21): config validation rules share one pass.

// src/config/schema-class/validate.ts — config validation
import { AUTOROUTE_SCENARIOS, type Config, PROVIDER_AUTH_MODES, type ProviderInstanceConfig, } from "../schema";
import { FEATURE_PROFILES, } from "../schema/features";
import { validateAcpProfiles, validateHarnessQueue, validateHarnessTranscripts, } from "../sections/harness";
import { validateMcpConfig, } from "../sections/mcp";
import {
  COMPACTION_KEEP_LAST_BOUNDS,
  COMPACTION_THRESHOLD_BOUNDS,
  isCompactionModelRole,
  isCompactionStrategy,
  isLorePrefilterMode,
  PROMPT_BUDGET_BOUNDS,
  RECOMMENDED_CONTEXT_AUTO,
  RECOMMENDED_CONTEXT_BOUNDS,
} from "../sections/prompt";

import { validateComfyUIModels, } from "./validate-comfyui";

function validateByoKey(config: Config,): void {
  const secret = config.byoKey?.encryptionKey;
  if (config.byoKey?.enabled && secret && secret.length < 32) {
    throw new Error("byoKey.encryptionKey must be at least 32 characters when BYOK is enabled",);
  }
}

/**
 * @param value - operator-configured desired context window (0 = auto)
 * @throws {Error} If the value is neither auto nor a bounded integer.
 */
function validateRecommendedContextTokens(value: number | undefined | null,): void {
  if (value === undefined || value === null) { return; }

  const valid = Number.isInteger(value,) &&
    (value === RECOMMENDED_CONTEXT_AUTO ||
      (value >= RECOMMENDED_CONTEXT_BOUNDS.min && value <= RECOMMENDED_CONTEXT_BOUNDS.max));

  if (!valid) {
    throw new Error(
      `Invalid prompt.recommendedContextTokens: ${String(value,)}. ` +
        `Must be ${RECOMMENDED_CONTEXT_AUTO} (auto) or ${RECOMMENDED_CONTEXT_BOUNDS.min}-${RECOMMENDED_CONTEXT_BOUNDS.max}`,
    );
  }
}

/**
 * Feature profiles gate surfaces; an explicit unknown value is boot-rot.
 * @param config - Merged config to check.
 * @throws {Error} If features.profile is explicitly unknown.
 */
function validateFeatureProfile(config: Config,): void {
  const profile = config.features?.profile;
  if (profile !== undefined && !(FEATURE_PROFILES as readonly string[]).includes(profile,)) {
    throw new Error(
      `Invalid features.profile: "${profile}". Must be one of: ${FEATURE_PROFILES.join(", ",)}`,
    );
  }
}

/**
 * Standalone ComfyUI auto-start: reject malformed values at load rather than
 * at spawn time (a non-array `args` or a port-less `baseUrl` would otherwise
 * surface as a runtime failure inside the boot background job).
 * @param config - Fully merged config to check, after defaults are applied.
 * @throws {Error} If the comfyui auto-start block is malformed.
 */
function validateComfyUIAutoStart(config: Config,): void {
  const cfg = config.generation?.autoStart?.comfyui;
  if (!cfg) { return; }
  if (typeof cfg.enabled !== "boolean") {
    throw new Error("generation.autoStart.comfyui.enabled must be a boolean",);
  }

  if (typeof cfg.binary !== "string" || cfg.binary.trim() === "") {
    throw new Error("generation.autoStart.comfyui.binary must be a non-empty string",);
  }

  if (!Array.isArray(cfg.args,) || !cfg.args.every((arg,) => typeof arg === "string")) {
    throw new Error("generation.autoStart.comfyui.args must be an array of strings",);
  }

  if (cfg.baseUrl !== undefined && (typeof cfg.baseUrl !== "string" || !/^https?:\/\/.+:\d+/.test(cfg.baseUrl,))) {
    throw new Error(
      `generation.autoStart.comfyui.baseUrl must be an http(s) URL with an explicit port: "${String(cfg.baseUrl,)}"`,
    );
  }

  if (
    cfg.readinessTimeoutMs !== undefined && (!Number.isFinite(cfg.readinessTimeoutMs,) || cfg.readinessTimeoutMs <= 0)
  ) {
    throw new Error("generation.autoStart.comfyui.readinessTimeoutMs must be a positive number",);
  }
}

/**
 * Configurable prompt caps must be non-negative integers; the semantic score
 * floor is a 0-1 fraction and the compaction role a known enum.
 * @param prompt - merged prompt config
 * @throws {Error} If a cap, score floor or model role is invalid.
 */
/**
 * RAG knobs must be positive integers (overlap may be 0); the score floor
 * is a 0-1 fraction and the fusion weights non-negative.
 * @param rag - merged rag config
 * @throws {Error} If any rag knob is invalid.
 */
function validateRagCaps(rag: Config["rag"],): void {
  for (
    const field of [
      "topK",
      "maxTokens",
      "maxChunkChars",
      "uploadMaxBytes",
      "maxChunksPerDoc",
      "uploadPerMin",
      "queryPerMin",
      "retrieveTimeoutMs",
    ] as const
  ) {
    const value = rag[field];
    if (!Number.isInteger(value,) || value < 1) {
      throw new Error(`Invalid rag.${field}: ${String(value,)}. Must be a positive integer`,);
    }
  }

  if (!Number.isInteger(rag.overlapChars,) || rag.overlapChars < 0) {
    throw new Error(`Invalid rag.overlapChars: ${String(rag.overlapChars,)}. Must be a non-negative integer`,);
  }

  if (!Number.isFinite(rag.minScore,) || rag.minScore < 0 || rag.minScore > 1) {
    throw new Error(`Invalid rag.minScore: ${String(rag.minScore,)}. Must be 0-1`,);
  }

  for (const field of ["lexicalWeight", "vectorWeight",] as const) {
    const value = rag[field];
    if (!Number.isFinite(value,) || value < 0) {
      throw new Error(`Invalid rag.${field}: ${String(value,)}. Must be a non-negative number`,);
    }
  }
}

/**
 * Plugin scan roots must be non-empty strings when present.
 * @param plugins - merged plugins config, when present
 * @throws {Error} If a root is not a non-empty string.
 */
function validatePluginsRoots(plugins: Config["plugins"],): void {
  if (plugins === undefined) { return; }
  if (!Array.isArray(plugins.roots,) || plugins.roots.some((root,) => typeof root !== "string" || root.trim() === "")) {
    throw new Error(`Invalid plugins.roots: ${String(plugins.roots,)}. Must be an array of non-empty strings`,);
  }
}

function validatePromptCaps(prompt: Config["prompt"],): void {
  for (
    const field of [
      "loreMaxCandidates",
      "loreMaxSteerings",
      "loreMaxConvergentEvents",
      "memoryFetchLimit",
      "memoryOtherParticipantLimit",
      "memorySemanticWindowMessages",
    ] as const
  ) {
    const value = prompt[field];
    if (!Number.isInteger(value,) || value < 0) {
      throw new Error(`Invalid prompt.${field}: ${String(value,)}. Must be a non-negative integer`,);
    }
  }

  const minScore = prompt.memorySemanticMinScore;
  if (!Number.isFinite(minScore,) || minScore < 0 || minScore > 1) {
    throw new Error(`Invalid prompt.memorySemanticMinScore: ${String(minScore,)}. Must be 0-1`,);
  }

  if (!isCompactionModelRole(prompt.compactionModelRole,)) {
    throw new Error(`Invalid prompt.compactionModelRole: "${prompt.compactionModelRole}"`,);
  }

  if (!isCompactionStrategy(prompt.compactionStrategy,)) {
    throw new Error(`Invalid prompt.compactionStrategy: "${prompt.compactionStrategy}"`,);
  }

  if (
    !Number.isInteger(prompt.compactionKeepLast,) ||
    prompt.compactionKeepLast < COMPACTION_KEEP_LAST_BOUNDS.min ||
    prompt.compactionKeepLast > COMPACTION_KEEP_LAST_BOUNDS.max
  ) {
    throw new Error(
      `Invalid prompt.compactionKeepLast: ${
        String(prompt.compactionKeepLast,)
      }. Must be ${COMPACTION_KEEP_LAST_BOUNDS.min}-${COMPACTION_KEEP_LAST_BOUNDS.max}`,
    );
  }

  if (
    !Number.isFinite(prompt.compactionThreshold,) ||
    prompt.compactionThreshold < COMPACTION_THRESHOLD_BOUNDS.min ||
    prompt.compactionThreshold > COMPACTION_THRESHOLD_BOUNDS.max
  ) {
    throw new Error(
      `Invalid prompt.compactionThreshold: ${
        String(prompt.compactionThreshold,)
      }. Must be ${COMPACTION_THRESHOLD_BOUNDS.min}-${COMPACTION_THRESHOLD_BOUNDS.max}`,
    );
  }

  if (!isLorePrefilterMode(prompt.lorePrefilter,)) {
    throw new Error(`Invalid prompt.lorePrefilter: "${prompt.lorePrefilter}"`,);
  }
}

/**
 * @param config - Fully merged config to check, after defaults are applied.
 * @throws {Error} If any config value fails schema validation.
 */
export const validate = (config: Config,): void => {
  if (!["sqlite", "postgres",].includes(config.db.type,)) {
    throw new Error(`Invalid db.type: "${config.db.type}"`,);
  }

  // `db.type=postgres` is accepted here: the runtime is always SQLite and
  // warns loudly about the ignored setting (see load/db-warnings.ts). A missing
  // `db.url` must not abort the boot — the URL is ignored anyway.

  const autorouteScenario = config.generation.autorouteScenario;
  if (
    autorouteScenario !== undefined &&
    !(AUTOROUTE_SCENARIOS as readonly string[]).includes(autorouteScenario,)
  ) {
    throw new Error(
      `Invalid generation.autorouteScenario: "${autorouteScenario}". Must be one of: ${
        AUTOROUTE_SCENARIOS.join(", ",)
      }`,
    );
  }

  validateFeatureProfile(config,);
  validateByoKey(config,);

  if (
    !Number.isFinite(config.server.port,) ||
    config.server.port < 0 || config.server.port > 65_535
  ) {
    throw new Error(`Invalid server.port: ${config.server.port}. Must be 0-65535`,);
  }

  if (!["trace", "debug", "info", "warn", "error", "fatal",].includes(config.logging.level,)) {
    throw new Error(`Invalid logging.level: "${config.logging.level}"`,);
  }

  for (const p of config.generation.providers.openaiCompatible) {
    if (!p.baseUrl) { throw new Error(`Provider "${p.name}" missing baseUrl`,); }
    if (!p.model) { throw new Error(`Provider "${p.name}" missing model`,); }
    validateProviderAuth(p,);
    validateModelPricing(p,);
    if (p.tokensPerDay !== undefined && !(p.tokensPerDay > 0)) {
      throw new Error(`Provider "${p.name}" tokensPerDay must be a positive number`,);
    }
  }

  for (const p of [config.generation.providers.anthropic, config.generation.providers.ollamaNative,]) {
    if (p) {
      validateProviderAuth(p,);
      validateModelPricing(p,);
    }

    if (p?.tokensPerDay !== undefined && !(p.tokensPerDay > 0)) {
      throw new Error(`Provider "${p.name}" tokensPerDay must be a positive number`,);
    }
  }

  const anthropic = config.generation.providers.anthropic;
  if (anthropic && !anthropic.apiKey && !anthropic.apiKeyEnv && !anthropic.subscriptionCredentialEnv) {
    throw new Error("generation.providers.anthropic requires apiKey",);
  }

  if (config.generation.providers.ollamaNative && !config.generation.providers.ollamaNative.baseUrl) {
    throw new Error("generation.providers.ollamaNative requires baseUrl",);
  }

  if (config.generation.providers.ollamaNative && !config.generation.providers.ollamaNative.model) {
    throw new Error("generation.providers.ollamaNative requires model",);
  }

  if (config.generation.providers.deepl && !config.generation.providers.deepl.authKey) {
    throw new Error("generation.providers.deepl requires authKey",);
  }

  if (config.generation.providers.deepl && !config.generation.providers.deepl.model) {
    throw new Error("generation.providers.deepl requires model (default target language)",);
  }

  if (
    config.generation.providers.libretranslate &&
    !config.generation.providers.libretranslate.baseUrl
  ) {
    throw new Error("generation.providers.libretranslate requires baseUrl",);
  }

  if (
    config.generation.providers.libretranslate &&
    !config.generation.providers.libretranslate.model
  ) {
    throw new Error("generation.providers.libretranslate requires model (default target language)",);
  }

  if (
    config.generation.providers.googleTranslate &&
    !config.generation.providers.googleTranslate.apiKey
  ) {
    throw new Error("generation.providers.googleTranslate requires apiKey",);
  }

  if (
    config.generation.providers.googleTranslate &&
    !config.generation.providers.googleTranslate.model
  ) {
    throw new Error("generation.providers.googleTranslate requires model (default target language)",);
  }

  if (
    config.headers.xFrameOptions !== null &&
    !["DENY", "SAMEORIGIN",].includes(config.headers.xFrameOptions,)
  ) {
    throw new Error(`Invalid headers.xFrameOptions: "${config.headers.xFrameOptions}"`,);
  }

  if (
    config.headers.crossOriginOpenerPolicy !== null &&
    !["same-origin", "same-origin-allow-popups",].includes(config.headers.crossOriginOpenerPolicy,)
  ) {
    throw new Error(`Invalid headers.crossOriginOpenerPolicy: "${config.headers.crossOriginOpenerPolicy}"`,);
  }

  if (
    config.headers.crossOriginEmbedderPolicy !== null &&
    !["require-corp", "credentialless",].includes(config.headers.crossOriginEmbedderPolicy,)
  ) {
    throw new Error(
      `Invalid headers.crossOriginEmbedderPolicy: "${config.headers.crossOriginEmbedderPolicy as string}"`,
    );
  }

  if (
    config.headers.crossOriginResourcePolicy !== null &&
    !["same-origin", "cross-origin",].includes(config.headers.crossOriginResourcePolicy,)
  ) {
    throw new Error(
      `Invalid headers.crossOriginResourcePolicy: "${config.headers.crossOriginResourcePolicy}"`,
    );
  }

  if (typeof config.web.editor !== "string" || config.web.editor.trim() === "") {
    throw new Error(`Invalid web.editor: "${config.web.editor}"`,);
  }

  // Prompt token budgets must sit inside the clamp bounds (sections/prompt.ts
  // clamps defensively; load-time validation surfaces the misconfiguration).
  const { min: budgetMin, max: budgetMax, } = PROMPT_BUDGET_BOUNDS;
  for (const field of ["loreTokenBudget", "memoryTokenBudget", "itemsTokenBudget",] as const) {
    const value = config.prompt[field];
    if (!Number.isFinite(value,) || value < budgetMin || value > budgetMax) {
      throw new Error(
        `Invalid prompt.${field}: ${String(value,)}. Must be ${budgetMin}-${budgetMax}`,
      );
    }
  }

  validatePromptCaps(config.prompt,);
  validateRagCaps(config.rag,);
  validatePluginsRoots(config.plugins,);

  // An explicit desired context window must be a bounded integer; 0 means
  // "follow the model window" and is the shipped default.
  validateRecommendedContextTokens(config.prompt.recommendedContextTokens,);

  // Declarative MCP servers: reject conflicting transports, shell-ish stdio
  // commands and non-http(s) endpoints at load, not at registration.
  validateMcpConfig(config.mcp,);

  // External harness profiles: duplicate names, unknown tier keys, and
  // non-`provider/id` models are config rot — reject at load, not at dispatch.
  validateAcpProfiles(config.harness.acp,);
  validateHarnessTranscripts(config.harness.transcripts,);
  validateHarnessQueue(config.harness.queue,);
  validateComfyUIModels(config,);
  validateComfyUIAutoStart(config,);
};

/**
 * @param config - Merged config to check.
 * @throws {Error} If an enabled BYOK store has a too-short master secret.
 */
const ENV_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * @param p - one provider instance
 * @throws {Error} when authMode / subscriptionCredentialEnv is malformed
 */
function validateProviderAuth(p: ProviderInstanceConfig,): void {
  if (p.authMode !== undefined && !(PROVIDER_AUTH_MODES as readonly string[]).includes(p.authMode,)) {
    throw new Error(
      `Provider "${p.name}" unknown authMode "${p.authMode}" (allowed: ${PROVIDER_AUTH_MODES.join(", ",)})`,
    );
  }

  if (p.subscriptionCredentialEnv !== undefined && !ENV_VAR_NAME.test(p.subscriptionCredentialEnv,)) {
    throw new Error(
      `Provider "${p.name}" subscriptionCredentialEnv must be an env var name, got "${p.subscriptionCredentialEnv}"`,
    );
  }
}

/**
 * @param p - one provider instance
 * @throws {Error} when a per-model pricingPer1M component is negative or non-finite
 */
function validateModelPricing(p: ProviderInstanceConfig,): void {
  for (const [model, limits,] of Object.entries(p.models ?? {},)) {
    const pricing = limits.pricingPer1M;
    if (!pricing) { continue; }
    for (const key of ["input", "output", "cacheWrite", "cacheRead",] as const) {
      const value = pricing[key];
      if (value !== undefined && !(Number.isFinite(value,) && value >= 0)) {
        throw new Error(`Provider "${p.name}" model "${model}" pricingPer1M.${key} must be a non-negative number`,);
      }
    }
  }
}

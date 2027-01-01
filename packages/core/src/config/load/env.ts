// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/load/env.ts — Environment variable application

import { isWellFormedBcp47, } from "../../../../i18n/src/bcp47";
import { jsonStringifyOr, } from "../../utils";
import { type Config, PROVIDER_AUTH_MODES, type ProviderAuthMode, type ProviderInstanceConfig, } from "../schema";
import { coerceValue, getTypeOfPath, parseFiniteNumber, setByPath, } from "./parse";

/**
 * @param config
 * @param environmentMap
 * @returns Config
 * @throws {Error} when an env value does not coerce to the path's type
 */
export function applyEnvironmentOverrides(config: Config, environmentMap: Record<string, string>,): Config {
  const result = structuredClone(config,) as unknown as Record<string, unknown>;
  for (const [environmentVariable, configPath,] of Object.entries(environmentMap,)) {
    const environmentValue = process.env[environmentVariable];
    if (environmentValue !== undefined) {
      const targetType = getTypeOfPath(config as unknown as Record<string, unknown>, configPath,);
      // Fail fast: coercing a malformed PORT to 0 would silently bind a random port.
      // A negative override is equally invalid (no numeric config field allows
      // negatives) and used to be clamped to the fallback.
      if (
        targetType === "number" && (environmentValue.trim() === "" || !Number.isFinite(Number(environmentValue,),) ||
          Number(environmentValue,) < 0)
      ) {
        throw new Error(
          `Environment variable ${environmentVariable} must be a non-negative finite number, got ${
            jsonStringifyOr(environmentValue,)
          }`,
        );
      }

      const coerced = coerceValue(environmentValue, targetType,);
      setByPath(result, configPath, coerced,);
    }
  }

  return result as unknown as Config;
}

/**
 * True when `path` resolves to a defined value (e.g. an explicit nested key in the same file).
 * @param obj
 * @param path
 */
function hasPath(obj: Record<string, unknown>, path: string,): boolean {
  let current: unknown = obj;
  for (const part of path.split(".",)) {
    if (typeof current !== "object" || current === null) { return false; }
    current = (current as Record<string, unknown>)[part];
  }

  return current !== undefined;
}

/**
 * Lift flat ENV_MAP-style keys (e.g. `TELEMETRY_PII_SECRET`) from a parsed
 * env-file object to their nested config paths (e.g.
 * `observability.telemetry.piiSecret`). An explicit nested key in the same
 * file wins; the flat key is removed either way. Raw process.env still wins
 * over everything via applyEnvironmentOverrides.
 * @param parsed Parsed env-file content (mutated in place). May be null.
 * @param environmentMap ENV_VAR -> dot.path mapping.
 * @returns Record
 */
export function liftFlatEnvKeys(
  parsed: Record<string, unknown> | null,
  environmentMap: Record<string, string>,
): Record<string, unknown> {
  if (parsed === null || typeof parsed !== "object") { return parsed ?? {}; }
  for (const [environmentVariable, configPath,] of Object.entries(environmentMap,)) {
    const flatValue = parsed[environmentVariable];
    if (flatValue === undefined || typeof flatValue === "object") { continue; }
    if (hasPath(parsed, configPath,)) {
      delete parsed[environmentVariable];
      continue;
    }

    setByPath(parsed, configPath, flatValue,);
    delete parsed[environmentVariable];
  }

  return parsed;
}

/**
 * Spellings that turn a boolean env var on. Mirrors the disabled-value set
 * used for system_config flags (`"false"|"0"|"off"|"no"`).
 */
const ENABLED_VALUES = new Set(["true", "1", "on", "yes",],);

/**
 * Create a default provider instance from LLM_PROVIDER_* env vars
 * @param config
 * @throws {Error} when LLM_PROVIDER_LOCALE is not a well-formed BCP-47 tag
 * @returns void
 */
export function applyProviderEnvVars(config: Config,): void {
  const baseUrl = process.env.LLM_PROVIDER_BASE_URL;
  if (!baseUrl) { return; }

  // Unset keeps the permissive default; a present-but-unrecognised value
  // denies, so a typo fails closed rather than silently admitting a user's
  // credential to the provider.
  const allowUserKey = process.env.LLM_PROVIDER_ALLOW_USER_KEY?.trim().toLowerCase();

  // FEAT-model-native-locale-config: an operator-declared native locale must
  // be a well-formed BCP-47 tag (free-form — models speak more than the 10
  // UI-registry languages); a malformed value fails config load (loader
  // throw convention) instead of silently degrading translation targets.
  const locale = process.env.LLM_PROVIDER_LOCALE;
  if (locale !== undefined && !isWellFormedBcp47(locale,)) {
    throw new Error(
      `LLM_PROVIDER_LOCALE: malformed locale "${locale}". Expected a BCP-47 tag like "en" or "en-US"`,
    );
  }

  const authModeRaw = process.env.LLM_PROVIDER_AUTH_MODE?.trim().toLowerCase();
  if (authModeRaw !== undefined && !(PROVIDER_AUTH_MODES as readonly string[]).includes(authModeRaw,)) {
    throw new Error(
      `LLM_PROVIDER_AUTH_MODE: unknown auth mode "${authModeRaw}". Expected one of: ${PROVIDER_AUTH_MODES.join(", ",)}`,
    );
  }

  const authMode = authModeRaw as ProviderAuthMode | undefined;
  // Name only: the credential VALUE stays in the process/instance env and is
  // resolved at provider construction (subscriptionCredentialEnv), never
  // copied into this config object.
  const subscriptionCredentialEnv = process.env.LLM_PROVIDER_SUBSCRIPTION_CREDENTIAL_ENV?.trim() || undefined;

  const provider: ProviderInstanceConfig = {
    name: process.env.LLM_PROVIDER_NAME ?? "default",
    label: process.env.LLM_PROVIDER_LABEL ?? "Default Provider",
    baseUrl,
    apiKey: process.env.LLM_PROVIDER_API_KEY,
    authMode,
    subscriptionCredentialEnv,
    model: process.env.LLM_PROVIDER_MODEL ?? "default",
    timeout: parseFiniteNumber(process.env.LLM_PROVIDER_TIMEOUT ?? "", 30_000, 0,),
    retries: parseFiniteNumber(process.env.LLM_PROVIDER_RETRIES ?? "", 3, 0,),
    allowUserApiKey: allowUserKey === undefined ? true : ENABLED_VALUES.has(allowUserKey,),
    locale,
    models: {},
  };

  // Replace a same-named entry instead of appending: loadConfig() runs on
  // every hot reload, and unconditional pushes accumulated duplicates.
  const providers = config.generation.providers.openaiCompatible;
  const existing = providers.findIndex((entry,) => entry.name === provider.name);
  if (existing >= 0) { providers[existing] = provider; }
  else { providers.push(provider,); }

  if (!config.generation.defaultProvider && process.env.LLM_DEFAULT_PROVIDER) {
    config.generation.defaultProvider = process.env.LLM_DEFAULT_PROVIDER;
  }

  if (!config.generation.defaultProvider) {
    config.generation.defaultProvider = provider.name;
  }
}

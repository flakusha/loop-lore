// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-provider usage fetchers moved verbatim from usage-discovery.ts:
 * instance/credential resolution plus the OpenRouter and DeepL fetch
 * paths behind {@link fetchProviderUsage}.
 */
import type { Config, } from "../../config/schema";
import type { ProviderInstanceConfig, } from "../../config/schema/providers";
import { safeFetch, } from "../../utils";
import type { ProviderUsageSnapshot, UsageDiscoveryDeps, } from "./usage-discovery";
import { parseDeepLUsage, parseOpenRouter, } from "./usage-parsers";

const DEFAULT_TIMEOUT_MS = 5_000;
const ENV_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const OPENROUTER_HOST = "openrouter.ai";

export function findInstance(provider: string, cfg: Config | undefined,): ProviderInstanceConfig | undefined {
  const providers = cfg?.generation?.providers;
  return providers?.openaiCompatible?.find((i,) => i.name === provider) ??
    (providers?.anthropic?.name === provider ? providers.anthropic : undefined);
}

/**
 * Resolve the instance credential the way provider construction does
 * (subscription env ref, then apiKeyEnv, then inline apiKey) — but
 * soft: a malformed/missing env ref yields undefined (no fetch)
 * instead of throwing. The value never leaves this module.
 * @param instance - provider instance config
 * @returns the credential, or undefined when none resolves
 */
function resolveCredential(instance: ProviderInstanceConfig,): string | undefined {
  const isSubscription = instance.authMode === "subscription" || instance.authMode === "subscription-signin" ||
    instance.subscriptionCredentialEnv !== undefined;

  const ref = isSubscription && instance.subscriptionCredentialEnv
    ? instance.subscriptionCredentialEnv
    : instance.apiKeyEnv;

  if (ref !== undefined) {
    if (!ENV_VAR_NAME.test(ref,)) { return undefined; }
    return process.env[ref] || undefined;
  }

  return instance.apiKey || undefined;
}

async function fetchJson(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  deps: UsageDiscoveryDeps,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs,);
  try {
    // Test seam: adapt the narrow UsageFetch shape to typeof fetch.
    const fetchImpl = deps.fetchFn as typeof fetch | undefined;
    const result = await safeFetch<unknown>(url, {
      method: "GET",
      headers,
      signal: controller.signal,
      handle401: false,
      parseJson: true,
      ...(fetchImpl ? { fetchImpl, } : {}),
    },);

    return result.ok ? result.data : null;
  } finally {
    clearTimeout(timer,);
  }
}

async function fetchOpenRouter(
  instance: ProviderInstanceConfig,
  deps: UsageDiscoveryDeps,
): Promise<ProviderUsageSnapshot | null> {
  let url: string;
  try {
    if (new URL(instance.baseUrl,).hostname.toLowerCase() !== OPENROUTER_HOST) { return null; }
    url = new URL("/api/v1/key", instance.baseUrl,).href;
  } catch {
    return null;
  }

  const key = resolveCredential(instance,);
  if (key === undefined) { return null; }
  const body = await fetchJson(
    url,
    { Authorization: `Bearer ${key}`, },
    deps.timeoutMs ?? instance.timeout ?? DEFAULT_TIMEOUT_MS,
    deps,
  );

  return body === null ? null : parseOpenRouter(instance.name, body, Date.now(),);
}

async function fetchDeepLUsage(
  provider: string,
  cfg: Config,
  deps: UsageDiscoveryDeps,
): Promise<ProviderUsageSnapshot | null> {
  const deepl = cfg.generation?.providers?.deepl;
  if (!deepl || deepl.name !== provider || !deepl.authKey) { return null; }
  const base = deepl.freeTier ? "https://api-free.deepl.com" : "https://api.deepl.com";
  const body = await fetchJson(
    `${base}/v2/usage`,
    { "DeepL-Auth-Key": deepl.authKey, },
    deps.timeoutMs ?? deepl.timeout ?? DEFAULT_TIMEOUT_MS,
    deps,
  );

  return body === null ? null : parseDeepLUsage(provider, body, Date.now(),);
}

/**
 * Discover the current usage/quota snapshot for one registry provider
 * instance, using only the instance's own inference credential.
 * @param provider - registry provider/instance name
 * @param cfg - server config carrying instance credentials/base URLs
 * @param deps - optional fetch/timeout seams
 * @returns the snapshot, or null when unknown (no fetcher applies, no
 * credential resolves, or the request failed) — never throws
 */
export async function fetchProviderUsage(
  provider: string,
  cfg: Config | undefined,
  deps: UsageDiscoveryDeps = {},
): Promise<ProviderUsageSnapshot | null> {
  try {
    if (!cfg) { return null; }
    const deepl = cfg.generation?.providers?.deepl;
    if (deepl?.name === provider) { return await fetchDeepLUsage(provider, cfg, deps,); }
    const instance = findInstance(provider, cfg,);
    return instance ? await fetchOpenRouter(instance, deps,) : null;
  } catch {
    return null;
  }
}

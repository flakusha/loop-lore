// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Server provider materialization — turning stored descriptors into live
 * registry instances.
 *
 * Internal to the server provider store (see server-provider-store.ts for the
 * public API).
 */

import type { Kysely, } from "kysely";
import { getAllConfig, } from "../../admin/config";
import type { Config, ProviderInstanceConfig, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { getLogger, } from "../../logger";
import { asError, } from "../../utils";
import { AnthropicProvider, } from "./anthropic";
import { circuitBreaker, } from "./circuit-breaker";
import { OllamaNativeProvider, } from "./ollama-native";
import { OpenAiCompatibleProvider, } from "./openai-compatible";
import { registerProvider, unregisterProvider, } from "./registry";
import {
  descriptorNameFromKey,
  parseStoredServerProvider,
  resolveApprovedHosts,
  type ServerProviderKind,
  type StoredServerProvider,
} from "./server-provider-descriptor";
import type { LLMProvider, } from "./types";

/**
 * Warn through the structured logger when one is installed.
 * @param message - what went wrong
 * @param meta - structured context
 */
export function warnProviderStore(message: string, meta: Record<string, unknown>,): void {
  try {
    getLogger().child({ module: "server-provider-store", },).warn(message, meta,);
  } catch {
    // No root logger installed — the operation still succeeds.
  }
}

/**
 * Read every stored descriptor row. Malformed rows are skipped, not thrown.
 * @param db
 * @returns the stored providers, ordered by name
 */
export async function readStoredProviders(db: Kysely<DB>,): Promise<StoredServerProvider[]> {
  const rows = await getAllConfig(db,);
  const providers: StoredServerProvider[] = [];

  for (const row of rows) {
    const keyName = descriptorNameFromKey(row.key,);
    if (keyName === null) { continue; }

    const stored = parseStoredServerProvider(row.value,);
    if (!stored) {
      warnProviderStore("Skipping malformed provider descriptor", { key: row.key, },);
      continue;
    }

    // The key names the instance; a descriptor whose name disagrees with its
    // own key can never be addressed by name, so it is malformed too.
    if (stored.name !== keyName) {
      warnProviderStore("Skipping provider descriptor whose name does not match its key", {
        key: row.key,
        name: stored.name,
      },);

      continue;
    }

    providers.push(stored,);
  }

  return providers.sort((a, b,) => a.name.localeCompare(b.name,));
}

/** A constructed provider plus the instance config it was built from. */
export interface PreparedProvider {
  /** The instance config merged into the live provider list. */
  instance: ProviderInstanceConfig;
  /** Which provider family the instance materializes as. */
  kind: ServerProviderKind;
  /** The constructed provider, ready to register. */
  provider: LLMProvider;
}

/**
 * Raised when a stored provider cannot be materialized.
 *
 * The operator input was accepted — the instance itself could not be brought
 * up. Distinct from `ServerProviderValidationError`, which rejects the input.
 */
export class ServerProviderMaterializationError extends Error {
  /**
   * @param message - the real reason the provider could not be materialized
   */
  constructor(message: string,) {
    super(message,);
    this.name = "ServerProviderMaterializationError";
  }
}

/** Outcome of probing a stored descriptor for materialization. */
export type ProbeResult =
  | { ok: true; prepared: PreparedProvider }
  | { ok: false; error: string };

/**
 * Build the provider for a stored descriptor WITHOUT registering it.
 *
 * Construction validates the base URL against the approved hosts, so an
 * unusable descriptor fails here — before anything is persisted or registered.
 * @param provider - the stored descriptor
 * @param apiKey - the opened API key, or undefined when none is stored
 * @throws {ProviderError} When the provider configuration is rejected.
 */
export function prepareProvider(
  provider: StoredServerProvider,
  apiKey: string | undefined,
): PreparedProvider {
  const kind = provider.kind ?? "openai-compatible";
  const instance: ProviderInstanceConfig = {
    name: provider.name,
    label: provider.label,
    baseUrl: provider.baseUrl,
    model: provider.model,
    apiKey,
    timeout: provider.timeout,
    retries: provider.retries,
    allowUserApiKey: provider.allowUserApiKey,
    models: provider.pricingPer1M
      ? { [provider.model]: { contextLimit: 0, maxOutput: 0, pricingPer1M: provider.pricingPer1M, }, }
      : {},
    allowedHosts: provider.allowedHosts,
  };

  switch (kind) {
    case "anthropic":
      return { instance, kind, provider: new AnthropicProvider(instance,), };
    case "ollama-native":
      return { instance, kind, provider: new OllamaNativeProvider(instance,), };
    default:
      return { instance, kind, provider: new OpenAiCompatibleProvider(instance,), };
  }
}

/**
 * Probe a stored descriptor WITHOUT registering it.
 *
 * The probe mirrors the boot path exactly: the host approval is re-checked and
 * the provider is constructed. The caller therefore learns the REAL reason a
 * provider is not live instead of re-deriving a proxy one.
 * @param provider - the stored descriptor
 * @param apiKey - the opened API key, or undefined when none is stored
 * @returns the prepared provider, or the reason it could not be built
 */
export function probeProvider(
  provider: StoredServerProvider,
  apiKey: string | undefined,
): ProbeResult {
  try {
    resolveApprovedHosts(provider.baseUrl, provider.allowedHosts,);
  } catch (error) {
    return { ok: false, error: asError(error,).message, };
  }

  try {
    return { ok: true, prepared: prepareProvider(provider, apiKey || undefined,), };
  } catch (error) {
    return { ok: false, error: asError(error,).message, };
  }
}

/**
 * Register a prepared provider and merge its config into the live list.
 *
 * The registry keeps the FIRST instance for a name, so an update must
 * unregister before registering.
 * @param config - live config; the instance is merged into it
 * @param name - the provider instance name
 * @param prepared - the constructed provider and its instance config
 */
export function activateProvider(
  config: Config,
  name: string,
  prepared: PreparedProvider,
): void {
  unregisterProvider(name,);
  registerProvider(name, prepared.provider,);
  circuitBreaker.register(name,);

  // The native families are singletons in the config schema — the last saved
  // instance wins the slot while the registry keeps every name.
  if (prepared.kind === "anthropic") {
    config.generation.providers.anthropic = prepared.instance;
    return;
  }

  if (prepared.kind === "ollama-native") {
    config.generation.providers.ollamaNative = prepared.instance;
    return;
  }

  const instances = config.generation.providers.openaiCompatible;
  const index = instances.findIndex((entry,) => entry.name === name);
  if (index >= 0) {
    instances[index] = prepared.instance;
  } else {
    instances.push(prepared.instance,);
  }
}

/**
 * Prune a provider instance from the live config list.
 * @param config - live config
 * @param name - the provider instance name
 */
export function removeServerProviderInstance(config: Config, name: string,): void {
  const instances = config.generation.providers.openaiCompatible;
  const index = instances.findIndex((entry,) => entry.name === name);
  if (index >= 0) {
    instances.splice(index, 1,);
  }

  if (config.generation.providers.anthropic?.name === name) {
    config.generation.providers.anthropic = undefined;
  }

  if (config.generation.providers.ollamaNative?.name === name) {
    config.generation.providers.ollamaNative = undefined;
  }

  if (config.generation.defaultProvider === name) {
    config.generation.defaultProvider = "";
    delete config.generation.defaultModels[name];
  }
}

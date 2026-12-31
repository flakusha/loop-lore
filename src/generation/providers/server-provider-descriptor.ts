// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 274
/**
 * Server provider descriptors — the persisted, non-secret shape of an
 * operator-entered provider instance.
 *
 * A descriptor lives in `system_config` under `provider.<name>.config` as
 * JSON; the API key lives beside it under `provider.<name>.apiKey` and is
 * sealed by `setConfig` (secret-classified key). Pure module — no DB, no
 * registry access.
 */

import { type PricingPer1M, } from "../routing/provider-pricing";

/** Provider kinds the first-run wizard can materialize. */
export const SERVER_PROVIDER_KINDS = ["openai-compatible", "anthropic", "ollama-native",] as const;

/** Provider kinds the first-run wizard can materialize. */
export type ServerProviderKind = (typeof SERVER_PROVIDER_KINDS)[number];

/**
 * @param value - the raw `kind` of a persisted descriptor
 * @returns true when the value names a materializable provider kind
 */
export function isServerProviderKind(value: unknown,): value is ServerProviderKind {
  return typeof value === "string" && (SERVER_PROVIDER_KINDS as readonly string[]).includes(value,);
}

/** Prefix of the `system_config` keys that hold a provider descriptor. */
const DESCRIPTOR_KEY_PREFIX = "provider.";

/** Suffix of the `system_config` keys that hold a provider descriptor. */
const DESCRIPTOR_KEY_SUFFIX = ".config";

/**
 * @param name - provider instance name
 * @returns the `system_config` key holding the JSON descriptor
 */
export function serverProviderDescriptorKey(name: string,): string {
  return `${DESCRIPTOR_KEY_PREFIX}${name}${DESCRIPTOR_KEY_SUFFIX}`;
}

/**
 * @param name - provider instance name
 * @returns the `system_config` key holding the (sealed) API key
 */
export function serverProviderSecretKey(name: string,): string {
  return `${DESCRIPTOR_KEY_PREFIX}${name}.apiKey`;
}

/**
 * @param key - a `system_config` key
 * @returns the provider instance name the key holds a descriptor for, or null
 *   when the key is not a descriptor key
 */
export function descriptorNameFromKey(key: string,): string | null {
  if (!key.startsWith(DESCRIPTOR_KEY_PREFIX,) || !key.endsWith(DESCRIPTOR_KEY_SUFFIX,)) { return null; }

  const name = key.slice(DESCRIPTOR_KEY_PREFIX.length, key.length - DESCRIPTOR_KEY_SUFFIX.length,);
  return name === "" ? null : name;
}

/** Whether a stored provider instance is live in the provider registry. */
export type ServerProviderState = "live" | "error";

/** Public descriptor of a stored provider instance — never carries key material. */
export interface ServerProviderDescriptor {
  name: string;
  label: string;
  baseUrl: string;
  model: string;
  /** Hosts the operator approved for this instance (SSRF validator allowlist). */
  allowedHosts: string[];
  /**
   * Which provider family the instance materializes as. Absent on rows the
   * wizard wrote before kinds existed — those are openai-compatible.
   */
  kind?: ServerProviderKind;
  /** Whether a sealed API key is stored for this instance. */
  hasApiKey: boolean;
  /** Whether the instance accepts user BYO API keys. */
  allowUserApiKey: boolean;
  /** Admin-filled $/1M components for the default model; absent = unknown. */
  pricingPer1M?: PricingPer1M;
  /** Whether the instance is live in the provider registry. */
  state: ServerProviderState;
  /** Why the instance is not live — present only in the "error" state. */
  error?: string;
}

/** The persisted descriptor — the JSON stored under `provider.<name>.config`. */
export interface StoredServerProvider {
  name: string;
  label: string;
  baseUrl: string;
  model: string;
  allowedHosts: string[];
  timeout: number;
  retries: number;
  allowUserApiKey: boolean;
  setDefault: boolean;
  /**
   * Which provider family the instance materializes as. Optional so rows the
   * wizard wrote before kinds existed still parse — absent means
   * openai-compatible.
   */
  kind?: ServerProviderKind;
  /** Admin-filled $/1M components for the default model; absent = unknown. */
  pricingPer1M?: PricingPer1M;
}

export {
  assertValidServerProviderName,
  isLoopbackBaseUrl,
  parseStoredServerProvider,
  resolveApprovedHosts,
  ServerProviderValidationError,
} from "./server-provider-validate";

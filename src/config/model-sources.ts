// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Resolve `generation.localModels.sources` into the enabled model sources and
 * their default. Absent config keeps HuggingFace enabled and every other source
 * disabled; `huggingface: false` turns off HuggingFace server downloads.
 */

import {
  isModelSourceId,
  MODEL_SOURCE_IDS,
  type ModelSourceId,
} from "../generation/model-acquisition/source";
import type { Config, } from "./schema";

/** Loopback hostnames allowed for hfEndpoint proxy. */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]",],);

/**
 * Validate and normalize a configured HuggingFace endpoint origin.
 * Loopback only (SSRF guard): remote hosts are rejected.
 * @param value - raw config value
 * @returns normalized origin (`protocol//host[:port]`) with no trailing slash
 * @throws {Error} when the value is not a loopback http/https URL
 */
export function assertLoopbackHfEndpoint(value: string,): string {
  let url: URL;
  try {
    url = new URL(value,);
  } catch {
    throw new Error("generation.localModels.hfEndpoint must be a valid http(s) URL",);
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("generation.localModels.hfEndpoint must use http or https",);
  }

  if (url.username || url.password) {
    throw new Error("generation.localModels.hfEndpoint must not include credentials",);
  }

  if (url.search || url.hash) {
    throw new Error("generation.localModels.hfEndpoint must not include query or fragment",);
  }

  if (url.pathname !== "/" && url.pathname !== "") {
    throw new Error("generation.localModels.hfEndpoint must be an origin without a path",);
  }

  const host = url.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host,)) {
    throw new Error("generation.localModels.hfEndpoint must be loopback only (localhost, 127.0.0.1, or ::1)",);
  }

  return url.origin;
}

/**
 * @param config - instance config
 * @returns validated hfEndpoint origin, or undefined when unset
 * @throws {Error} when configured but not a loopback http(s) origin
 */
export function resolveHfEndpoint(config: Config,): string | undefined {
  const raw = config.generation?.localModels?.hfEndpoint;
  if (raw === undefined) { return undefined; }
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error("generation.localModels.hfEndpoint must be a non-empty string",);
  }

  return assertLoopbackHfEndpoint(raw.trim(),);
}

/** Enabled source ids in registry order plus the default (null when none). */
export interface ModelSourceSelection {
  enabled: ModelSourceId[];
  default: ModelSourceId | null;
}

/**
 * @param config - instance config
 * @returns enabled sources and the effective default source
 */
export function resolveModelSources(config: Config,): ModelSourceSelection {
  const sources = config.generation?.localModels?.sources;
  const enabled = MODEL_SOURCE_IDS.filter((id,) => {
    const toggle = sources?.[id];
    if (toggle === undefined) { return id === "huggingface"; }
    return typeof toggle === "boolean" ? toggle : (toggle.enabled ?? true);
  },);

  // Unset default uses the first enabled source; an explicit default that is
  // disabled or unknown fails closed rather than silently switching sources.
  const configured = sources?.default;
  const defaultSource = configured === undefined
    ? (enabled[0] ?? null)
    : (enabled.includes(configured,) ? configured : null);

  return { enabled, default: defaultSource, };
}

/**
 * @param config - instance config
 * @returns enabled source ids in registry order
 */
export function resolveEnabledSources(config: Config,): ModelSourceId[] {
  return resolveModelSources(config,).enabled;
}

/**
 * @param config - instance config
 * @returns the default enabled source, or null when unset or disabled
 */
export function defaultModelSource(config: Config,): ModelSourceId | null {
  return resolveModelSources(config,).default;
}

/**
 * Validate a request's source against the enabled set.
 * @param config - instance config
 * @param source - requested source id, or undefined for the configured default
 * @returns the enabled source id
 * @throws {Error} when the source is unknown, disabled, or no default is enabled
 */
export function assertSourceEnabled(config: Config, source: string | undefined,): ModelSourceId {
  const selection = resolveModelSources(config,);
  if (source === undefined) {
    if (selection.default === null) { throw new Error("no model source is enabled",); }
    return selection.default;
  }

  if (!isModelSourceId(source,)) { throw new Error(`unknown model source: ${source}`,); }
  if (!selection.enabled.includes(source,)) { throw new Error(`model source is disabled: ${source}`,); }
  return source;
}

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

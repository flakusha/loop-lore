// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-model $/1M pricing derivation (operator OPTION C, 2026-12-20).
 *
 * Components (PricingPer1M, defined on the config seam in
 * packages/core/src/config/schema/providers.ts) are USD per 1M tokens.
 * They are recorded only where a source provides them — admin fill in
 * config / the setup-provider API, or an already-fetched provider
 * catalog entry (pricingPer1MFromCatalogRaw) — and never fabricated.
 * Absent pricing stays unknown: derivation yields undefined, and the
 * router keeps its existing unknown-last ranking (never excluded,
 * never a blocker). This module performs no network calls.
 */
import type { PricingPer1M, } from "../../../packages/core/src/config/schema";

export type { PricingPer1M, };

/** Component keys, in derivation precedence order. */
const COMPONENTS = ["input", "output", "cacheWrite", "cacheRead",] as const;

/**
 * Input-weighted default mix for the legacy scalar: chat turns are
 * input-heavy, so input tokens dominate the blended per-token rate.
 * ponytail: fixed 0.7/0.3 split until per-response input/output/cache
 * token splits are captured per (provider, model) — then weight by the
 * observed split instead.
 */
const INPUT_WEIGHT = 0.7;

/** A usable component value: a finite, non-negative number. */
function usable(value: number | undefined,): number | undefined {
  return typeof value === "number" && Number.isFinite(value,) && value >= 0 ? value : undefined;
}

/**
 * Keep only the usable components of an untrusted pricing value.
 * @param value - candidate pricing object (config row, API body, catalog)
 * @returns the sanitized components, or undefined when nothing usable remains
 */
export function sanitizePricingPer1M(value: PricingPer1M | undefined | null,): PricingPer1M | undefined {
  if (!value || typeof value !== "object") { return undefined; }
  const out: PricingPer1M = {};
  for (const key of COMPONENTS) {
    const component = usable(value[key],);
    if (component !== undefined) { out[key] = component; }
  }

  return Object.keys(out,).length > 0 ? out : undefined;
}

/**
 * Validate admin-filled components: every present component must be a
 * finite, non-negative number.
 * @param value - candidate pricing object from config
 * @returns true when every present component is usable
 */
export function isPricingPer1MValid(value: PricingPer1M | undefined,): boolean {
  if (value === undefined) { return true; }
  if (!value || typeof value !== "object") { return false; }
  return COMPONENTS.every((key,) => value[key] === undefined || usable(value[key],) !== undefined);
}

/**
 * Derive the router's legacy blended scalar (USD per 1k tokens) from
 * $/1M components. Input/output are weighted 0.7/0.3 over whichever of
 * them is present (renormalized); cache components do not enter the
 * scalar while no cache hit-rate data exists (they stay on the
 * candidate for a future split-aware scorer) — except that cache-only
 * pricing still derives a scalar from the cache components present, so
 * partial information is never discarded. Unusable components are
 * ignored, exactly as if absent.
 * @param pricing - per-model $/1M components, when known
 * @returns USD per 1k tokens, or undefined when nothing is known
 */
export function deriveCostPer1kTokens(pricing: PricingPer1M | undefined,): number | undefined {
  const clean = sanitizePricingPer1M(pricing,);
  if (!clean) { return undefined; }

  const input = clean.input;
  const output = clean.output;
  let per1M: number;
  if (input !== undefined || output !== undefined) {
    const inputW = input === undefined ? 0 : INPUT_WEIGHT;
    const outputW = output === undefined ? 0 : 1 - INPUT_WEIGHT;
    per1M = ((input ?? 0) * inputW + (output ?? 0) * outputW) / (inputW + outputW);
  } else {
    const present = COMPONENTS.flatMap((key,) => clean[key] === undefined ? [] : [clean[key]!,]);
    per1M = present.reduce((sum, v,) => sum + v, 0,) / present.length;
  }

  return per1M / 1000;
}

/** Parse one catalog price field (per-token number or numeric string). */
function perTokenToPer1M(value: unknown,): number | undefined {
  const num = typeof value === "string" ? Number(value,) : typeof value === "number" ? value : Number.NaN;
  // "-1" is the OpenRouter router/no-fixed-price sentinel; any negative
  // rate is likewise "no fixed price", never a usable component.
  return Number.isFinite(num,) && num >= 0 ? num * 1_000_000 : undefined;
}

/**
 * Derive $/1M components from an already-fetched catalog entry's raw
 * pricing object (OpenRouter /models shape: per-token prompt /
 * completion / input_cache_read / input_cache_write). Pure passthrough
 * of data the caller already fetched — no network.
 * @param raw - the raw catalog entry (e.g. ModelInfo.raw)
 * @returns components in USD per 1M tokens, or undefined when the entry
 *   carries no usable pricing
 */
export function pricingPer1MFromCatalogRaw(raw: Record<string, unknown> | undefined,): PricingPer1M | undefined {
  const pricing = raw?.pricing;
  if (!pricing || typeof pricing !== "object" || Array.isArray(pricing,)) { return undefined; }
  const entry = pricing as Record<string, unknown>;
  const out: PricingPer1M = {};
  const input = perTokenToPer1M(entry.prompt,);
  if (input !== undefined) { out.input = input; }
  const output = perTokenToPer1M(entry.completion,);
  if (output !== undefined) { out.output = output; }
  const cacheRead = perTokenToPer1M(entry.input_cache_read,);
  if (cacheRead !== undefined) { out.cacheRead = cacheRead; }
  const cacheWrite = perTokenToPer1M(entry.input_cache_write,);
  if (cacheWrite !== undefined) { out.cacheWrite = cacheWrite; }
  return Object.keys(out,).length > 0 ? out : undefined;
}

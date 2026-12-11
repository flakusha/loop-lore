// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Profile pricing — the price riding the DISCOVERED candidate: the harness
 * advertised the model, and the provider publishing it names a price.
 * Split from `profile-selector.ts` (size gate): admission stays in the
 * selector, pricing lives here.
 */
import type { ProfileRegistry, } from "./profile-registry";
import type { TurnCandidate, } from "./profile-selector";

/**
 * The prices the DISCOVERED models carry: the models the candidate profiles
 * advertise, priced from the provider registry — one projection per
 * profile, so a profile's advertised list is priced once per turn.
 * @param registry - probed profile registry
 * @param candidates - the admitted candidates
 * @returns model id to USD per 1k tokens (absent when unknown).
 */
export async function discoveredCosts(
  registry: ProfileRegistry,
  candidates: TurnCandidate[],
): Promise<Map<string, number>> {
  // Lazy: keeps the provider-registry subtree out of this module's
  // import-time graph; cached after first load.
  const { listedHarnessModels, toRoutableCandidates, } = await import("./model-discovery");
  const prices = new Map<string, number>();
  const profiles = [...new Set(candidates.map((candidate,) => candidate.profile),),];
  for (const profile of profiles) {
    const probe = await registry.ensureProbed(profile,);
    const cfg = registry.config(profile,);
    if (!cfg) { continue; }

    const entries = listedHarnessModels({ profile: cfg, models: probe.models, discoveredAt: probe.probedAt ?? 0, },);
    for (const candidate of toRoutableCandidates(entries, { now: Date.now(), },)) {
      if (candidate.costPer1kTokens !== undefined) { prices.set(candidate.model, candidate.costPer1kTokens,); }
    }
  }

  return prices;
}

/**
 * A candidate's price: a caller-supplied price wins over the discovered one.
 * @param costs - caller-supplied prices by model id
 * @param discovered - the prices the discovered candidates carry
 * @param model - the candidate's model id
 * @returns USD per 1k tokens, or undefined when unknown.
 */
export function costOf(
  costs: Map<string, number>,
  discovered: Map<string, number>,
  model: string,
): number | undefined {
  return costs.get(model,) ?? discovered.get(model,);
}

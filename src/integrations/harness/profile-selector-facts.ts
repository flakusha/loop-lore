// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Candidate fact lookups — the prognosis view of an admitted candidate and
 * the free-tier fact shared with admission. Split from `profile-selector.ts`
 * (size gate): pure fact gathering lives here, orchestration stays in the
 * selector. Collaborators arrive explicitly, as in `profile-pricing.ts`;
 * model-discovery stays lazily loaded (see the note in the selector).
 */
import { type HarnessFlavor, } from "../../config/schema/harness";
import { toDate, } from "../../utils/date";
import { type PrognosisCandidate, } from "./budget-prognosis";
import { type FreeTierObservation, resolveFreeTier, } from "./free-tier";
import { costOf, } from "./profile-pricing";
import { type ProfileRegistry, } from "./profile-registry";
import { type TurnCandidate, } from "./profile-selector-types";
import { providerTosGated, } from "./provider-tos";
import { type UsageLedger, } from "./usage-ledger";

/**
 * The already-available facts prognosis needs about one admitted candidate:
 * the discovered price, whether the flavor is subscription-backed, and the
 * tokens left in the profile's daily window. Cache allocation and latency
 * have no source yet, so rules 2 and 4 stay inert at this seam.
 * @param deps - registry, ledger, injected costs and clock
 * @param options - the admitted candidate, discovered prices and live listing
 * @returns the prognosis view of that candidate.
 */
export async function prognosisFacts(
  deps: {
    registry: ProfileRegistry;
    ledger: UsageLedger;
    costs: Map<string, number>;
    clock: () => number;
  },
  options: {
    candidate: TurnCandidate;
    discovered: Map<string, number>;
    advertised: readonly string[];
  },
): Promise<PrognosisCandidate> {
  const { candidate, discovered, advertised, } = options;
  const cfg = deps.registry.config(candidate.profile,);
  const cap = cfg?.limits?.tokensPerDay;
  const used = deps.ledger.snapshot().find((row,) => row.profile === candidate.profile)?.tokensInDay ?? 0;
  const free = await freeTierFact(
    { costs: deps.costs, clock: deps.clock, },
    {
      profile: candidate.profile,
      flavor: cfg?.harness ?? "omp",
      model: candidate.model,
      advertised,
    },
  );

  return {
    profile: candidate.profile,
    tier: candidate.tier,
    model: candidate.model,
    costPer1kTokens: costOf(deps.costs, discovered, candidate.model,),
    free,
    subscription: cfg === undefined ? undefined : providerTosGated(cfg.harness,),
    remainingTokens: cap === undefined ? null : Math.max(0, cap - used,),
  };
}

/**
 * The same live-advertised + published-cost free fact the prognosis seam
 * uses, shared with admission so a zero-cost id cannot slip past its ack.
 * model-discovery stays lazily loaded (see the note at the imports).
 * @param deps - injected costs and clock
 * @param options - profile, flavor, model, live listing and whether to
 *   ignore injected cost hints (admission gates vendor facts only)
 * @returns `true` free, `false` known paid, `null` unknown.
 */
export async function freeTierFact(
  deps: {
    costs: Map<string, number>;
    clock: () => number;
  },
  options: {
    profile: string;
    flavor: HarnessFlavor;
    model: string;
    advertised: readonly string[];
    publishedOnly?: boolean;
  },
): Promise<boolean | null> {
  const { profile, flavor, model, advertised, } = options;
  // Lazy: keeps the provider-registry subtree out of the import-time graph.
  const { publishedCost, } = await import("./model-discovery");
  const price = options.publishedOnly === true
    ? publishedCost(model,)
    : deps.costs.get(model,) ?? publishedCost(model,);

  const now = deps.clock();
  const observation: FreeTierObservation | null = advertised.includes(model,)
    ? {
      model,
      flavor,
      profile,
      source: "harness",
      free: price === undefined ? null : price === 0,
      observedAt: toDate(now,).toISOString(),
    }
    : null;

  return resolveFreeTier({
    model,
    flavor,
    profile,
    observation,
    now,
  },).free;
}

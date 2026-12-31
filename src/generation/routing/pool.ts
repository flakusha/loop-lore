// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 359

/**
 * Candidate pool construction for generation surfaces (autorouting Slices 5-6).
 *
 * One rule (master plan §4): the surface is caller-declared via
 * `TaskSignal.taskType`; `harness` is programming, `interactive-turn` /
 * `auto-gen` / every aux task name are non-programming. For non-programming
 * surfaces, `coding-plan-restricted` members without the admin
 * non-programming ack in force are dropped BEFORE any ranking, and a pool
 * emptied by that filter fails with a named error listing the excluded
 * members. Slice 7 (aux) consumes `buildCandidatePool` with the same
 * signature; aux counts as non-programming.
 *
 * Auth-mode provability for generation instances: an `openaiCompatible` /
 * `anthropic` instance classifies `unrestricted-api` unless its baseUrl is
 * local (`local`) or it proves subscription auth (`authMode`
 * `subscription`/`subscription-signin`, or a `subscriptionCredentialEnv`
 * ref — env NAME only, value resolved at provider construction and never
 * copied into shared config/chat/actor state), which classifies
 * `coding-plan-restricted` fail-closed. A name with no configured instance
 * falls back to the harness-flavor default via `providerTosRestriction` — known
 * subscription-capable flavors (codex, claude-code, cursor, …) fail closed
 * to restricted; unknown names are admitted (registry membership implies an
 * endpoint provider with no subscription-auth proof in config).
 */
import type { Config, } from "../../config/schema";
import { type AckedUsesFor, ackedUsesFromMap, } from "../../integrations/harness/profile-admission";
import {
  findInstanceConfig,
  instanceRestriction,
  instanceTokensPerDay,
  isNonProgrammingSurface,
  useDenialCode,
} from "./pool-tos";
import { deriveCostPer1kTokens, type PricingPer1M, sanitizePricingPer1M, } from "./provider-pricing";
import { type TaskSignal, usesForSignal, } from "./task-signal";
import { INSTANCE_POOL, sharedTokenLedger, type TokenLedger, type TokenPoolScope, } from "./token-ledger";
import { type ProviderUsageSnapshot, sharedUsageDiscovery, } from "./usage-discovery";

/** Result of {@link buildCandidatePool}. */
export interface CandidatePool<T,> {
  admitted: T[];
  /** ToS denial codes (`tos_nonprogramming_unacknowledged|tos_use_denied:<name>:<use>`) for dropped members. */
  excluded: string[];
}

/** Optional ledger/model seams for {@link buildCandidatePool}. */
export interface BuildCandidatePoolOpts<T,> {
  /** Token ledger to probe; defaults to the shared ledger. */
  ledger?: TokenLedger;
  /** Ledger pool scope; defaults to the instance pool. */
  scope?: TokenPoolScope;
  /** Per-candidate ledger model; defaults to candidate.model, then the instance default model. */
  modelFor?: (candidate: T,) => string;
  /** Candidate name treated as pinned: exempt from cap and prognosis filters. */
  pinnedName?: string;
  /** Discovered-usage snapshot lookup; defaults to the shared discovery cache peek. */
  usageSnapshotFor?: (name: string,) => ProviderUsageSnapshot | null;
  /**
   * Per-use ack resolver; defaults to the legacy binary ack mapped onto its
   * non-programming uses (Slice 3 replaces it with the composite store).
   */
  ackedUsesFor?: AckedUsesFor;
}

/** Candidate pricing fields the USD conversion reads (absent = unknown). */
interface PricedCandidate {
  pricingPer1M?: PricingPer1M;
  costPer1kTokens?: number;
}

/**
 * Approximate affordable tokens for a USD-only snapshot, or undefined
 * when no conversion is possible (unknown/zero price, unusable
 * `remainingUsd`) — the caller then keeps the candidate unchanged.
 * Formula: `remainingUsd * 1e6 / pricePer1M`, where `pricePer1M` is
 * the CONSERVATIVE (highest) of the usable per-1M prices: the input
 * component, the 0.7/0.3 input/output blend derived by
 * `deriveCostPer1kTokens`, and the legacy `costPer1kTokens` scalar
 * scaled to per-1M. Input-only pricing would overestimate affordable
 * tokens whenever output is pricier than input, so taking the max
 * keeps the drop decision on the safe side (fewer false keeps).
 * Cache write/read components are ignored here: without a hit-rate
 * split they say nothing about the cost of a fresh turn, and a
 * cache-only price therefore never converts. A zero price is a known
 * price of nothing — it would divide by zero / budget infinity — so
 * it is treated as no conversion, exactly like an unknown price.
 */
function usdBudgetTokens(candidate: PricedCandidate, remainingUsd: number,): number | undefined {
  if (!Number.isFinite(remainingUsd,) || remainingUsd < 0) { return undefined; }
  const clean = sanitizePricingPer1M(candidate.pricingPer1M,);
  const prices: number[] = [];
  if (clean?.input !== undefined) { prices.push(clean.input,); }
  if (clean && (clean.input !== undefined || clean.output !== undefined)) {
    const derived = deriveCostPer1kTokens(clean,);
    if (derived !== undefined) { prices.push(derived * 1000,); }
  }

  const scalar = candidate.costPer1kTokens;
  if (typeof scalar === "number" && Number.isFinite(scalar,) && scalar >= 0) { prices.push(scalar * 1000,); }
  const positive = prices.filter((p,) => p > 0);
  if (positive.length === 0) { return undefined; }
  return remainingUsd * 1_000_000 / Math.max(...positive,);
}

/**
 * Build the candidate pool for one signal: ToS-filter BEFORE ranking, never
 * score-then-filter. Throws a named error when a non-empty candidate set is
 * emptied by the filter. Slice 7 (aux) entry point — same signature.
 *
 * Filter precedence (hard before soft; a pinned candidate is exempt from
 * both ledger filters):
 * 1. ToS restriction (throws the named empty-pool error when it empties).
 * 2. D4 budget cap: an instance with `tokensPerDay` configured drops
 *    candidates whose shared-ledger entry is exhausted at that cap
 *    (instance pool; BYO user-pool debits never count toward it). This
 *    may empty the pool — admitted `[]` flows to the downstream failure
 *    path, with no fallback and no throw here.
 * 3. D5 prognosis (interactive-turn only, when the signal carries
 *    `estimatedTokens`): candidates whose remaining cap headroom is
 *    below the estimate drop BEFORE ranking; if that would empty the
 *    pool, the cap-filtered pool stands (provider 429-fold is the
 *    backstop) — prognosis never empties the pool. A discovered usage
 *    snapshot with known `tokensRemaining` below the estimate drops
 *    the same way (absent snapshot = no change); pinned exempt. A
 *    USD-only snapshot (`remainingUsd` without `tokensRemaining`,
 *    e.g. OpenRouter) is converted with the candidate price (see
 *    `usdBudgetTokens`) and drops the same way when the affordable
 *    token count is below the estimate.
 * @param signal - caller-declared task signal
 * @param candidates - pool members (each carries its registry `name`)
 * @param cfg - server config for auth-mode proof, when available
 * @param acks - admin non-programming ack map; absent = no acks in force
 * @param opts - ledger/scope/model/pin seams; defaults = shared ledger, instance pool
 * @returns admitted members plus exclusion codes
 * @throws {Error} named empty-pool error when the ToS filter excludes
 * every candidate from a non-empty candidate set
 */
export function buildCandidatePool<T extends { name: string },>(
  signal: TaskSignal,
  candidates: readonly T[],
  cfg?: Config,
  acks: Readonly<Record<string, boolean>> = {},
  opts: BuildCandidatePoolOpts<T> = {},
): CandidatePool<T> {
  if (!isNonProgrammingSurface(signal.taskType,) || candidates.length === 0) {
    return { admitted: [...candidates,], excluded: [], };
  }

  const requiredUses = usesForSignal(signal,);
  const ackedUsesFor = opts.ackedUsesFor ?? ((name: string,) => ackedUsesFromMap(acks, name,));
  const admitted: T[] = [];
  const excluded: string[] = [];
  for (const candidate of candidates) {
    const code = useDenialCode(candidate.name, cfg, requiredUses, ackedUsesFor(candidate.name,),);
    if (code) {
      excluded.push(code,);
    } else {
      admitted.push(candidate,);
    }
  }

  if (admitted.length === 0) {
    throw new Error(
      `${excluded.join(", ",)}: no admissible provider for ${signal.taskType} surface; ` +
        `excluded restricted providers: ${excluded.map((c,) => c.split(":",).slice(1,).join(":",)).join(", ",)}`,
    );
  }

  const ledger = opts.ledger ?? sharedTokenLedger;
  const scope = opts.scope ?? INSTANCE_POOL;
  const modelFor = opts.modelFor ??
    ((c: T,): string => (c as { model?: string }).model ?? findInstanceConfig(c.name, cfg,)?.model ?? "");

  const isPinned = (c: T,): boolean => opts.pinnedName !== undefined && c.name === opts.pinnedName;

  let pool = admitted.filter((c,) =>
    isPinned(c,) || !ledger.isExhausted({
      scope,
      provider: c.name,
      model: modelFor(c,),
      tokensPerDay: instanceTokensPerDay(c.name, cfg,),
    },)
  );

  if (signal.taskType === "interactive-turn" && signal.estimatedTokens !== undefined && pool.length > 0) {
    const estimate = signal.estimatedTokens;
    const usageSnapshotFor = opts.usageSnapshotFor ?? ((name: string,): ProviderUsageSnapshot | null => {
      // Fire-and-forget population (never awaited here): first turn sees
      // no snapshot, later turns within TTL benefit. Local instances have
      // no discovery fetcher and are skipped entirely.
      if (instanceRestriction(name, cfg,) !== "local") {
        sharedUsageDiscovery.refreshInBackground(name, { cfg, },);
      }

      return sharedUsageDiscovery.peek(name,);
    });

    const kept = pool.filter((c,) => {
      if (isPinned(c,)) { return true; }
      const cap = instanceTokensPerDay(c.name, cfg,);
      if (
        cap !== undefined &&
        ledger.remainingTokens({ scope, provider: c.name, model: modelFor(c,), tokensPerDay: cap, },) < estimate
      ) {
        return false;
      }

      const snap = usageSnapshotFor(c.name,);
      if (snap?.tokensRemaining !== undefined) { return snap.tokensRemaining >= estimate; }
      // USD-only snapshot (e.g. OpenRouter): convert through the
      // candidate price; no usable price = no conversion = keep.
      if (snap?.remainingUsd !== undefined) {
        const budget = usdBudgetTokens(c as PricedCandidate, snap.remainingUsd,);
        if (budget !== undefined) { return budget >= estimate; }
      }

      return true;
    },);

    if (kept.length > 0) { pool = kept; }
  }

  return { admitted: pool, excluded, };
}

export { type ChatPin, parseChatPin, readActorPin, readChatPin, } from "./pool-pin";
export {
  assertPinnedAdmissible,
  instanceRestriction,
  instanceTokensPerDay,
  instanceTosApplicability,
  isExcludedFromNonProgramming,
  isNonProgrammingSurface,
  type SurfaceClass,
  surfaceClass,
} from "./pool-tos";

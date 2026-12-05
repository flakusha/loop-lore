// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 635
// Cohesive selector: capability, budget, health and cost gates are one ordered decision.

/**
 * ProfileSelector — ordered candidate selection over probed profiles.
 *
 * Rules, in order (spec §2.3):
 *   1. capability match — tier capabilities ⊇ task requirement
 *   2. limit budget — instance-owned UsageLedger (rpm / tokensPerDay / quota)
 *   3. health — instance-owned ProfileBreaker skips open profiles
 *   4. cost — cheapest `costPer1kTokens` first, then a soft quality/headroom
 *      tie-break; hard admission above is never reordered by it
 *
 * Rule 4's price rides the DISCOVERED candidate: the model the harness
 * advertised, priced from the provider registry
 * (`ProviderCapabilities.costPer1kTokens`). Unknown when no provider
 * publishes a price for it — then the failover order stands.
 *
 * Candidate admission also carries the ToS acknowledgement guard
 * (TASK-harness-tos-acknowledgement-dispatch-guard, scoped by
 * BUG-tos-dispatch-guard-denies-local-api-profiles-that-the-bindin): only
 * subscription-backed flavors (`providerTosGated`) require
 * `tosGrayzoneAcknowledged: true`; local/api profiles stay ungated. The
 * ack and the master switch are read from the EFFECTIVE admin-settings
 * view (UI toggles), falling back to the file config while the store is
 * unseeded; a gated profile without an acknowledgement is denied with the
 * `tos_unacknowledged` skip code.
 *
 * Only the `failover` strategy exists in this slice: `runTurn` walks the
 * ordered candidates and rotates to the next (profile, tier) on failure.
 */

import { type HarnessCapability, type HarnessFlavor, type HarnessTierId, } from "../../config/schema/harness";
import { rankByCharacteristics, } from "../../generation/routing/characteristics";
import { recordRoutingDecision, } from "../../generation/routing/decision-record";
import { emitLimitHit, limitHitReasonFromLedger, } from "../../generation/routing/limit-hit";
import { compareCandidateQuality, qualityScoreFor, } from "../../generation/routing/quality";
import { getChildLogger, } from "../../logger";
import type { GradingCharacteristicRow, } from "../../models/grading-shadow";
import { safeJsonStringify, } from "../../utils";
import { type HonkboxModelRecord, type HonkboxModelsResult, } from "../honkbox/models";
import {
  type HarnessAcpAdapter,
  HarnessAcpError,
  type HarnessAdapterFactory,
  HarnessAuthRequiredError,
  type HarnessTurnResult,
  type HarnessUsageReport,
  type ThreadSpawnScope,
} from "./adapter-types";
import {
  getHarnessAdminFileConfig,
  getHarnessAdminSettings,
  isHarnessAdminSettingsSeeded,
} from "./admin-settings";
import { prognose, type PrognosisCandidate, type PrognosisTask, } from "./budget-prognosis";
import { balanceCandidates, type LoadBalanceCandidate, type LoadBalanceUrgency, } from "./load-balance";
import { covers, freeTierTosDenied, pinnedTo, tosDenied, } from "./profile-admission";
import { ProfileBreaker, } from "./profile-breaker";
import { costOf, discoveredCosts, } from "./profile-pricing";
import { type ProfileRegistry, } from "./profile-registry";
import { providerTosGated, } from "./provider-tos";
import { recordHarnessSkipReason, } from "./skip-reason-counters";
// NOTE: model-discovery loads lazily in discoveredCosts (not at module top):
// its provider-registry subtree breaks module linking when pulled into
// heavily-mocked graphs (server bootstrap tests) at import time.
import { toDate, } from "../../utils/date";
import { ACP_AUTH_REQUIRED_REASON, } from "./acp-auth-required";
import { type FreeTierObservation, resolveFreeTier, } from "./free-tier";
import { FREE_TIER_UNACKNOWLEDGED, } from "./free-tier-tos";
import { checkHarnessModelPin, } from "./model-id-gate";
import { type UsageLedger, } from "./usage-ledger";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 544
/**
 * ProfileSelector — ordered candidate selection over probed profiles.
 *
 * Rules, in order (spec §2.3):
 *   1. capability match — tier capabilities ⊇ task requirement
 *   2. limit budget — instance-owned UsageLedger (rpm / tokensPerDay / quota)
 *   3. health — instance-owned ProfileBreaker skips open profiles
 *   4. cost — cheapest `costPer1kTokens` first, then a soft quality/headroom
 *      tie-break; hard admission above is never reordered by it
 *
 * Rule 4's price rides the DISCOVERED candidate: the model the harness
 * advertised, priced from the provider registry
 * (`ProviderCapabilities.costPer1kTokens`). Unknown when no provider
 * publishes a price for it — then the failover order stands.
 *
 * Candidate admission also carries the ToS acknowledgement guard
 * (TASK-harness-tos-acknowledgement-dispatch-guard, scoped by
 * BUG-tos-dispatch-guard-denies-local-api-profiles-that-the-bindin): only
 * subscription-backed flavors (`providerTosGated`) require
 * `tosGrayzoneAcknowledged: true`; local/api profiles stay ungated. The
 * ack and the master switch are read from the EFFECTIVE admin-settings
 * view (UI toggles), falling back to the file config while the store is
 * unseeded; a gated profile without an acknowledgement is denied with the
 * `tos_unacknowledged` skip code.
 *
 * Only the `failover` strategy exists in this slice: `runTurn` walks the
 * ordered candidates and rotates to the next (profile, tier) on failure.
 */
// NOTE: model-discovery loads lazily in discoveredCosts (not at module top):
// its provider-registry subtree breaks module linking when pulled into
// heavily-mocked graphs (server bootstrap tests) at import time.

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 544
/**
 * ProfileSelector — ordered candidate selection over probed profiles.
 *
 * Rules, in order (spec §2.3):
 *   1. capability match — tier capabilities ⊇ task requirement
 *   2. limit budget — instance-owned UsageLedger (rpm / tokensPerDay / quota)
 *   3. health — instance-owned ProfileBreaker skips open profiles
 *   4. cost — cheapest `costPer1kTokens` first, then a soft quality/headroom
 *      tie-break; hard admission above is never reordered by it
 *
 * Rule 4's price rides the DISCOVERED candidate: the model the harness
 * advertised, priced from the provider registry
 * (`ProviderCapabilities.costPer1kTokens`). Unknown when no provider
 * publishes a price for it — then the failover order stands.
 *
 * Candidate admission also carries the ToS acknowledgement guard
 * (TASK-harness-tos-acknowledgement-dispatch-guard, scoped by
 * BUG-tos-dispatch-guard-denies-local-api-profiles-that-the-bindin): only
 * subscription-backed flavors (`providerTosGated`) require
 * `tosGrayzoneAcknowledged: true`; local/api profiles stay ungated. The
 * ack and the master switch are read from the EFFECTIVE admin-settings
 * view (UI toggles), falling back to the file config while the store is
 * unseeded; a gated profile without an acknowledgement is denied with the
 * `tos_unacknowledged` skip code.
 *
 * Only the `failover` strategy exists in this slice: `runTurn` walks the
 * ordered candidates and rotates to the next (profile, tier) on failure.
 */
// NOTE: model-discovery loads lazily in discoveredCosts (not at module top):
// its provider-registry subtree breaks module linking when pulled into
// heavily-mocked graphs (server bootstrap tests) at import time.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 544
/**
 * ProfileSelector — ordered candidate selection over probed profiles.
 *
 * Rules, in order (spec §2.3):
 *   1. capability match — tier capabilities ⊇ task requirement
 *   2. limit budget — instance-owned UsageLedger (rpm / tokensPerDay / quota)
 *   3. health — instance-owned ProfileBreaker skips open profiles
 *   4. cost — cheapest `costPer1kTokens` first, then a soft quality/headroom
 *      tie-break; hard admission above is never reordered by it
 *
 * Rule 4's price rides the DISCOVERED candidate: the model the harness
 * advertised, priced from the provider registry
 * (`ProviderCapabilities.costPer1kTokens`). Unknown when no provider
 * publishes a price for it — then the failover order stands.
 *
 * Candidate admission also carries the ToS acknowledgement guard
 * (TASK-harness-tos-acknowledgement-dispatch-guard, scoped by
 * BUG-tos-dispatch-guard-denies-local-api-profiles-that-the-bindin): only
 * subscription-backed flavors (`providerTosGated`) require
 * `tosGrayzoneAcknowledged: true`; local/api profiles stay ungated. The
 * ack and the master switch are read from the EFFECTIVE admin-settings
 * view (UI toggles), falling back to the file config while the store is
 * unseeded; a gated profile without an acknowledgement is denied with the
 * `tos_unacknowledged` skip code.
 *
 * Only the `failover` strategy exists in this slice: `runTurn` walks the
 * ordered candidates and rotates to the next (profile, tier) on failure.
 */
// NOTE: model-discovery loads lazily in discoveredCosts (not at module top):
// its provider-registry subtree breaks module linking when pulled into
// heavily-mocked graphs (server bootstrap tests) at import time.

import { validateModelForFlavor, } from "./flavor-model-ids";
import { publishedCost, } from "./model-discovery";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 635
// Cohesive selector: capability, budget, health and cost gates are one ordered decision.
/**
 * ProfileSelector — ordered candidate selection over probed profiles.
 *
 * Rules, in order (spec §2.3):
 *   1. capability match — tier capabilities ⊇ task requirement
 *   2. limit budget — instance-owned UsageLedger (rpm / tokensPerDay / quota)
 *   3. health — instance-owned ProfileBreaker skips open profiles
 *   4. cost — cheapest `costPer1kTokens` first, then a soft quality/headroom
 *      tie-break; hard admission above is never reordered by it
 *
 * Rule 4's price rides the DISCOVERED candidate: the model the harness
 * advertised, priced from the provider registry
 * (`ProviderCapabilities.costPer1kTokens`). Unknown when no provider
 * publishes a price for it — then the failover order stands.
 *
 * Candidate admission also carries the ToS acknowledgement guard
 * (TASK-harness-tos-acknowledgement-dispatch-guard, scoped by
 * BUG-tos-dispatch-guard-denies-local-api-profiles-that-the-bindin): only
 * subscription-backed flavors (`providerTosGated`) require
 * `tosGrayzoneAcknowledged: true`; local/api profiles stay ungated. The
 * ack and the master switch are read from the EFFECTIVE admin-settings
 * view (UI toggles), falling back to the file config while the store is
 * unseeded; a gated profile without an acknowledgement is denied with the
 * `tos_unacknowledged` skip code.
 *
 * Only the `failover` strategy exists in this slice: `runTurn` walks the
 * ordered candidates and rotates to the next (profile, tier) on failure.
 */
// NOTE: model-discovery loads lazily in discoveredCosts (not at module top):
// its provider-registry subtree breaks module linking when pulled into
// heavily-mocked graphs (server bootstrap tests) at import time.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 544
/**
 * ProfileSelector — ordered candidate selection over probed profiles.
 *
 * Rules, in order (spec §2.3):
 *   1. capability match — tier capabilities ⊇ task requirement
 *   2. limit budget — instance-owned UsageLedger (rpm / tokensPerDay / quota)
 *   3. health — instance-owned ProfileBreaker skips open profiles
 *   4. cost — cheapest `costPer1kTokens` first, then a soft quality/headroom
 *      tie-break; hard admission above is never reordered by it
 *
 * Rule 4's price rides the DISCOVERED candidate: the model the harness
 * advertised, priced from the provider registry
 * (`ProviderCapabilities.costPer1kTokens`). Unknown when no provider
 * publishes a price for it — then the failover order stands.
 *
 * Candidate admission also carries the ToS acknowledgement guard
 * (TASK-harness-tos-acknowledgement-dispatch-guard, scoped by
 * BUG-tos-dispatch-guard-denies-local-api-profiles-that-the-bindin): only
 * subscription-backed flavors (`providerTosGated`) require
 * `tosGrayzoneAcknowledged: true`; local/api profiles stay ungated. The
 * ack and the master switch are read from the EFFECTIVE admin-settings
 * view (UI toggles), falling back to the file config while the store is
 * unseeded; a gated profile without an acknowledgement is denied with the
 * `tos_unacknowledged` skip code.
 *
 * Only the `failover` strategy exists in this slice: `runTurn` walks the
 * ordered candidates and rotates to the next (profile, tier) on failure.
 */
// NOTE: model-discovery loads lazily in discoveredCosts (not at module top):
// its provider-registry subtree breaks module linking when pulled into
// heavily-mocked graphs (server bootstrap tests) at import time.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 544
/**
 * ProfileSelector — ordered candidate selection over probed profiles.
 *
 * Rules, in order (spec §2.3):
 *   1. capability match — tier capabilities ⊇ task requirement
 *   2. limit budget — instance-owned UsageLedger (rpm / tokensPerDay / quota)
 *   3. health — instance-owned ProfileBreaker skips open profiles
 *   4. cost — cheapest `costPer1kTokens` first, then a soft quality/headroom
 *      tie-break; hard admission above is never reordered by it
 *
 * Rule 4's price rides the DISCOVERED candidate: the model the harness
 * advertised, priced from the provider registry
 * (`ProviderCapabilities.costPer1kTokens`). Unknown when no provider
 * publishes a price for it — then the failover order stands.
 *
 * Candidate admission also carries the ToS acknowledgement guard
 * (TASK-harness-tos-acknowledgement-dispatch-guard, scoped by
 * BUG-tos-dispatch-guard-denies-local-api-profiles-that-the-bindin): only
 * subscription-backed flavors (`providerTosGated`) require
 * `tosGrayzoneAcknowledged: true`; local/api profiles stay ungated. The
 * ack and the master switch are read from the EFFECTIVE admin-settings
 * view (UI toggles), falling back to the file config while the store is
 * unseeded; a gated profile without an acknowledgement is denied with the
 * `tos_unacknowledged` skip code.
 *
 * Only the `failover` strategy exists in this slice: `runTurn` walks the
 * ordered candidates and rotates to the next (profile, tier) on failure.
 */
// NOTE: model-discovery loads lazily in discoveredCosts (not at module top):
// its provider-registry subtree breaks module linking when pulled into
// heavily-mocked graphs (server bootstrap tests) at import time.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 544
/**
 * ProfileSelector — ordered candidate selection over probed profiles.
 *
 * Rules, in order (spec §2.3):
 *   1. capability match — tier capabilities ⊇ task requirement
 *   2. limit budget — instance-owned UsageLedger (rpm / tokensPerDay / quota)
 *   3. health — instance-owned ProfileBreaker skips open profiles
 *   4. cost — cheapest `costPer1kTokens` first, then a soft quality/headroom
 *      tie-break; hard admission above is never reordered by it
 *
 * Rule 4's price rides the DISCOVERED candidate: the model the harness
 * advertised, priced from the provider registry
 * (`ProviderCapabilities.costPer1kTokens`). Unknown when no provider
 * publishes a price for it — then the failover order stands.
 *
 * Candidate admission also carries the ToS acknowledgement guard
 * (TASK-harness-tos-acknowledgement-dispatch-guard, scoped by
 * BUG-tos-dispatch-guard-denies-local-api-profiles-that-the-bindin): only
 * subscription-backed flavors (`providerTosGated`) require
 * `tosGrayzoneAcknowledged: true`; local/api profiles stay ungated. The
 * ack and the master switch are read from the EFFECTIVE admin-settings
 * view (UI toggles), falling back to the file config while the store is
 * unseeded; a gated profile without an acknowledgement is denied with the
 * `tos_unacknowledged` skip code.
 *
 * Only the `failover` strategy exists in this slice: `runTurn` walks the
 * ordered candidates and rotates to the next (profile, tier) on failure.
 */
// NOTE: model-discovery loads lazily in discoveredCosts (not at module top):
// its provider-registry subtree breaks module linking when pulled into
// heavily-mocked graphs (server bootstrap tests) at import time.

/** Logger; null-safe — the selector must work before logger init. */
const log = (): ReturnType<typeof getChildLogger> => getChildLogger("harness-acp",);

/** Whether a failure proves tool effects already happened. */
function hasProvenSideEffects(error: HarnessAcpError,): boolean {
  const effects = error.sideEffects;
  return effects !== undefined && (effects.toolCalls > 0 || effects.toolResults > 0);
}
/** Skip code for a profile denied because its ToS greyzone acknowledgement is absent. */
export type HarnessDispatchSkipCode =
  | "tos_unacknowledged"
  | "free_tier_unacknowledged"
  | "model_not_allowed"
  | "model_not_advertised"
  | "quota_exhausted"
  | "rpm_exceeded"
  | "token_cap_exceeded";

/** The ToS acknowledgement skip code (stable, surfaced in zero-candidate errors). */
export const HARNESS_TOS_UNACKNOWLEDGED: HarnessDispatchSkipCode = "tos_unacknowledged";

/** The free-tier ToS skip code (same constant the pure gate denies with). */
export const HARNESS_FREE_TIER_UNACKNOWLEDGED: HarnessDispatchSkipCode = FREE_TIER_UNACKNOWLEDGED;

/** The explicit-model skip code (stable, surfaced in zero-candidate errors). */
export const HARNESS_MODEL_NOT_ALLOWED: HarnessDispatchSkipCode = "model_not_allowed";

/** The live-advertisement skip code (explicit id not advertised by the flavor). */
export const HARNESS_MODEL_NOT_ADVERTISED: HarnessDispatchSkipCode = "model_not_advertised";
/** One profile excluded from candidate admission, with the machine-readable why. */
export interface DispatchSkip {
  /** Denied profile name. */
  profile: string;
  /** Machine-readable denial reason (distinct from capability/limit/breaker skips). */
  code: HarnessDispatchSkipCode;
  /** Actionable detail for an explicit-model denial, when one exists. */
  reason?: string;
}

/** Task types that default to the `good` tier; everything else goes `fast`. */
const GOOD_TIER_TASK_TYPES = new Set(["planning", "design", "review",],);

/**
 * How a turn's adapter connection is obtained. A THREAD runs its own child
 * process under its own scope; the shared mode reuses the per-profile
 * connection of the registry.
 */
export type RunTurnOptions =
  | {
    connection: "shared";
    /** Pre-execution candidate admission; a denial propagates unchanged. */
    authorizeCandidate?: (candidate: TurnCandidate,) => Promise<void> | void;
  }
  | {
    connection: "thread";
    scope: ThreadSpawnScope;
    /** Pre-execution candidate admission; a denial propagates unchanged. */
    authorizeCandidate?: (candidate: TurnCandidate,) => Promise<void> | void;
  };
/** What the caller asks for. */
export interface TurnRequirement {
  /** Task type; defaults the tier when no explicit tier is given. */
  taskType: string;
  /** Turn correlation id for the emitted limit-hit event; never the prompt. */
  turnId?: string;
  /** Capabilities the tier must cover. */
  needsCapabilities: HarnessCapability[];
  /** Explicit tier preference (overrides the taskType default). */
  preferredTier?: HarnessTierId;
  /**
   * Pinned-only: restrict admission to this one admin-configured profile.
   * A pinned dispatch names the profile the gate cleared; omit for an
   * unpinned dispatch so the failover walk may choose any gated profile.
   * `default` is an alias, never a profile name, and must not appear here.
   */
  profile?: string;
  /** Higher priority prefers `good`; non-positive may keep `fast`. Gates still apply. */
  priority?: number;
  /** Explicit `provider/id`; admitted only when configured and advertised for the tier. */
  model?: string;
  /**
   * Declared routing-budget prognosis inputs (urgency / capability class /
   * token estimate). When present, the routing-rule budget of
   * `TASK-harness-budget-prognosis-and-execution-order` decides whether the
   * turn fits and in which order the admitted candidates run. Absent = no
   * prognosis, and the admission order below stands unchanged.
   */
  prognosis?: PrognosisTask;
  /**
   * Server-resolved absolute worktree root for this turn. Connections are
   * keyed by (profile, root); never accepted from an HTTP body.
   */
  worktreeRoot?: string;
}

/** One selectable (profile, tier) candidate. */
export interface TurnCandidate {
  profile: string;
  tier: HarnessTierId;
  model: string;
}

/** A finished, attributed turn. */
export interface AttributedTurn {
  result: HarnessTurnResult;
  profile: string;
  tier: HarnessTierId;
  model: string;
}

/** Selector collaborators, all instance-owned (no module singletons). */
export interface ProfileSelectorDeps {
  registry: ProfileRegistry;
  ledger: UsageLedger;
  breaker: ProfileBreaker;
}

/** Optional per-candidate metadata and admission knobs. */
export interface ProfileSelectorOptions {
  /**
   * Cost per 1k tokens per model id, for the cost tiebreak (USD). A price
   * given here wins over the one the discovered candidate carries.
   */
  costPer1kTokens?: Map<string, number>;
  /** Board quality scores by model id (normalized 0..1); absent = prior. */
  qualityByModel?: Map<string, number>;
  /** Quota poll TTL in ms (default 60s). */
  quotaPollTtlMs?: number;
  /** Clock driving the poll TTL; defaults to wall clock. */
  clock?: () => number;
  /** Honkbox catalog provider; tests inject one instead of a live GET. */
  honkboxModels?: () => Promise<HonkboxModelsResult>;
  /** Injected shadow-grading catalog; the selector never loads it. */
  characteristics?: readonly GradingCharacteristicRow[];
  /** Explicit opt-in for the advisory tie-break; off by default. */
  characteristicTieBreak?: boolean;
  /** Injected clock for catalog staleness (tests); defaults to wall clock. */
  characteristicNow?: number;
}

/**
 * Compare two candidates by cost, cheapest first.
 *
 * A candidate with NO known cost ranks LAST. The old comparator subtracted
 * `Infinity - Infinity` for two unknown costs: that is NaN, and the sort spec
 * treats a NaN comparator result as +0, so the tiebreak was silently inert.
 * These branches never return NaN.
 * @param costA - the first candidate's cost, or undefined when unknown
 * @param costB - the second candidate's cost, or undefined when equal
 * @returns negative when A is cheaper, positive when B is, 0 when equal
 */
export function compareCandidateCost(costA: number | undefined, costB: number | undefined,): number {
  if (costA === undefined) { return costB === undefined ? 0 : 1; }
  if (costB === undefined) { return -1; }
  return costA - costB;
}

/**
 * Whether a model id is configured on a profile's tiers (any profile when
 * `profile` is omitted or `default`). Configuration only — capability, ToS,
 * ledger, breaker and cost admission still happen in `ProfileSelector.walk`.
 * @param model - the requested `provider/id`
 * @param profile - optional profile name to restrict the check
 * @returns true when the id is admin-configured in that scope
 */
export function isConfiguredHarnessModel(model: string, profile?: string,): boolean {
  return getHarnessAdminFileConfig().profiles.some((p,) =>
    (profile === undefined || profile === "default" || p.name === profile) &&
    Object.values(p.tiers,).some((tier,) => tier.model === model)
  );
}

export class ProfileSelector {
  private readonly options: ProfileSelectorOptions;

  private readonly registry: ProfileRegistry;

  private readonly ledger: UsageLedger;

  private readonly breaker: ProfileBreaker;

  private readonly costs: Map<string, number>;

  private quality: Map<string, number>;

  private readonly quotaTtlMs: number;

  private readonly clock: () => number;

  private readonly quotaPolls = new Map<string, { at: number; trips: number }>();

  private honkboxCatalog: { at: number; result: HonkboxModelsResult } | null = null;

  /**
   * @param deps - registry + ledger + breaker (all injected)
   * @param options - optional cost/quality tables and poll knobs
   */
  constructor(deps: ProfileSelectorDeps, options: ProfileSelectorOptions = {},) {
    this.options = options;
    this.registry = deps.registry;
    this.ledger = deps.ledger;
    this.breaker = deps.breaker;
    this.costs = options.costPer1kTokens ?? new Map();
    this.quality = options.qualityByModel ?? new Map();
    this.quotaTtlMs = options.quotaPollTtlMs ?? 60_000;
    this.clock = options.clock ?? Date.now;
  }

  /**
   * Probe every configured profile and return the ordered candidate list:
   * capability match → limit budget → open breaker → cost tiebreak.
   * @param requirement - what the turn needs
   * @returns ordered candidates (possibly empty).
   */
  async select(requirement: TurnRequirement,): Promise<TurnCandidate[]> {
    return (await this.walk(requirement,)).candidates;
  }

  /**
   * Walk every configured profile and split admission into survivors and
   * ToS denials, so `runTurn` can attribute an empty candidate list to its
   * cause.
   * @param requirement - what the turn needs
   * @param threadId - the thread whose breaker is consulted; absent = shared
   * @returns ordered candidates plus the ToS acknowledgement denials.
   */
  private async walk(
    requirement: TurnRequirement,
    threadId?: string,
  ): Promise<{ candidates: TurnCandidate[]; skips: DispatchSkip[] }> {
    const wantedTier = requirement.preferredTier ??
      (GOOD_TIER_TASK_TYPES.has(requirement.taskType,) ? "good" : "fast");

    // Priority only biases tier order; it never touches capability, ToS,
    // ledger, breaker or cost admission below.
    const preferredByPriority = requirement.priority === undefined
      ? null
      : requirement.priority > 0
      ? "good"
      : "fast";

    const tiers: HarnessTierId[] = requirement.prognosis !== undefined
      // A declared prognosis owns the pool decision (rule 3), so both tiers
      // are admitted and the routing-rule budget picks among them.
      ? ["good", "fast",]
      : requirement.preferredTier !== undefined
      ? [wantedTier,]
      : preferredByPriority !== null && preferredByPriority !== wantedTier
      ? [preferredByPriority, wantedTier,]
      : requirement.model !== undefined
      ? [wantedTier, wantedTier === "good" ? "fast" : "good",]
      : [wantedTier,];

    // Master switch: the effective admin-settings view (UI toggle) once the
    // store is seeded; the raw file layer while unseeded. Off = no probing,
    // no candidates, no spawns (BUG-admin-settings-overrides-never-reach-
    // the-harness-dispatch-gu, AC "disabled override suppresses spawn even
    // with file enabled: true").
    const effective = isHarnessAdminSettingsSeeded() ? getHarnessAdminSettings() : null;
    if (effective && !effective.enabled) {
      recordRoutingDecision({
        source: "harness-profile-selector",
        taskType: requirement.taskType,
        strategy: "harness-admission",
        policySource: "admin-disabled",
        candidates: [],
        skips: [],
        outcome: "empty",
        at: new Date().toISOString(),
      },);

      return { candidates: [], skips: [], };
    }

    const candidates: TurnCandidate[] = [];
    const skips: DispatchSkip[] = [];
    const advertisedByProfile = new Map<string, readonly string[]>();
    for (const name of pinnedTo(this.registry, requirement,)) {
      const probe = await this.registry.ensureProbed(name, requirement.worktreeRoot,);
      if (probe.state !== "healthy") {
        recordHarnessSkipReason("health",);
        continue;
      }

      advertisedByProfile.set(name, probe.models,);
      const cfg = this.registry.config(name,);
      if (!cfg) { continue; }
      // Scope + ack: only subscription-backed flavors are gated; local/api
      // profiles stay ungated; an unknown flavor is fail-closed GATED
      // (BUG-tos-dispatch-guard-denies-local-api-profiles-that-the-bindin).
      if (tosDenied(cfg, effective,)) {
        recordHarnessSkipReason("tos_unacknowledged",);
        skips.push({ profile: name, code: HARNESS_TOS_UNACKNOWLEDGED, },);
        log()?.warn(
          "harness profile denied — ToS greyzone not acknowledged",
          { profile: name, code: HARNESS_TOS_UNACKNOWLEDGED, },
        );

        continue;
      }

      for (const tierId of tiers) {
        const tier = cfg.tiers[tierId];
        const probedTier = probe.tiers.find((t,) => t.tier === tierId);
        if (!tier || !probedTier?.advertised) { continue; }
        if (!covers(tier.capabilities, requirement.needsCapabilities,)) {
          recordHarnessSkipReason("capability",);
          continue;
        }

        // Vendor-published zero prices are the client-restricted free ids;
        // an injected admin cost hint is not a vendor free claim.
        const flavor = cfg.harness ?? "omp";
        const free = await this.freeTierFact({
          profile: name,
          flavor,
          model: tier.model,
          advertised: probe.models,
          publishedOnly: true,
        },);

        if (freeTierTosDenied({ flavor, model: tier.model, free, },)) {
          recordHarnessSkipReason("tos_unacknowledged",);
          skips.push({ profile: name, code: HARNESS_FREE_TIER_UNACKNOWLEDGED, },);
          log()?.warn("harness profile denied — free-tier ToS not acknowledged", {
            profile: name,
            model: tier.model,
            code: HARNESS_FREE_TIER_UNACKNOWLEDGED,
          },);

          continue;
        }

        if (requirement.model !== undefined) {
          if (requirement.model !== tier.model) {
            recordHarnessSkipReason("model_not_allowed",);
            skips.push({ profile: name, code: HARNESS_MODEL_NOT_ALLOWED, },);
            continue;
          }

          const verdict = checkHarnessModelPin({
            model: requirement.model,
            flavor: cfg.harness ?? "omp",
            advertisedModelIds: probe.models,
          },);

          if (!verdict.ok) {
            recordHarnessSkipReason("model_not_allowed",);
            skips.push({
              profile: name,
              code: HARNESS_MODEL_NOT_ALLOWED,
              reason: `${verdict.code}: ${verdict.reason}`,
            },);

            log()?.warn("harness explicit model refused", {
              profile: name,
              flavor: cfg.harness ?? "omp",
              code: verdict.code,
              reason: verdict.reason,
            },);

            continue;
          }
        }

        // single TTL-governed quota poll path; do not add pre-loop unconditional applyUsageReports (BUG 11)
        await this.pollQuota(name,);
        const verdict = this.ledger.check(name, cfg.limits,);
        if (!verdict.allowed) {
          recordHarnessSkipReason("quota",);
          const code = limitHitReasonFromLedger(verdict.reason,);
          skips.push({ profile: name, code, },);
          emitLimitHit({
            reason: code,
            provider: cfg.harness ?? name,
            model: tier.model,
            task: requirement.taskType,
            ...(requirement.turnId === undefined ? {} : { turnId: requirement.turnId, }),
            resetAtMs: verdict.retryAtMs,
          },);

          continue;
        }

        if (!this.breaker.allow(name, threadId,)) {
          recordHarnessSkipReason("breaker",);
          continue;
        }

        candidates.push({ profile: name, tier: tierId, model: tier.model, },);
      }
    }

    await this.filterNonTextHonkbox(candidates,);

    // Tier 6: only an explicit opt-in applies the pure advisory analyzer,
    // after ToS/capability/ledger/breaker/injection gates and before pricing.
    const advisory = this.options.characteristicTieBreak === true
      ? rankByCharacteristics(candidates, {
        rows: this.options.characteristics ?? [],
        now: this.options.characteristicNow ?? Date.now(),
        identity: (candidate,) => ({
          profile: candidate.profile,
          model: candidate.model,
          tier: candidate.tier,
          taskType: requirement.taskType,
        }),
      },)
      : undefined;

    if (advisory) {
      const rank = new Map(advisory.order.map((candidate, index,) => [candidate, index,] as const),);
      candidates.sort((a, b,) =>
        (rank.get(a,) ?? 0) - (rank.get(b,) ?? 0) ||
        compareCandidateQuality(qualityScoreFor(this.quality, a.model,), qualityScoreFor(this.quality, b.model,),)
      );
    }

    // The price rides the DISCOVERED candidate: the harness advertised the
    // model, and the provider publishing it names a price.
    const discovered = await discoveredCosts(this.registry, candidates,);
    // Soft tie-break only: quality/headroom order admitted candidates, never
    // gate them. Grading-derived signals from the ongoing grading research are
    // deliberately not consumed here.
    const usageByProfile = new Map(
      this.ledger.snapshot().map((snapshot,) => [snapshot.profile, snapshot.tokensInDay,] as const),
    );

    const balanceInput: LoadBalanceCandidate[] = candidates.map((candidate,) => {
      const limit = this.registry.config(candidate.profile,)?.limits?.tokensPerDay;
      const used = usageByProfile.get(candidate.profile,);
      return {
        profile: candidate.profile,
        tier: candidate.tier,
        model: candidate.model,
        cost: costOf(this.costs, discovered, candidate.model,),
        quality: qualityScoreFor(this.quality, candidate.model,),
        headroom: limit !== undefined && limit > 0 && Number.isFinite(limit,) && used !== undefined
          ? Math.max(0, Math.min(1, (limit - used) / limit,),)
          : undefined,
      };
    },);

    const urgency: LoadBalanceUrgency = requirement.priority === undefined
      ? "normal"
      : requirement.priority > 0
      ? "high"
      : "low";

    const ordered = balanceCandidates(balanceInput, {
      urgency,
      tierOrder: tiers,
      explicitModel: requirement.model,
    },);

    // Budget prognosis: the routing-rule budget owns the final admission
    // verdict — whether the turn fits at all, and the execution order. One
    // call site, after every existing gate has admitted its candidates.
    if (requirement.prognosis) {
      const byFact = new Map<PrognosisCandidate, TurnCandidate>();
      for (const candidate of ordered) {
        byFact.set(
          await this.prognosisFacts({
            candidate,
            discovered,
            advertised: advertisedByProfile.get(candidate.profile,) ?? [],
          },),
          candidate,
        );
      }

      const decision = prognose(requirement.prognosis, [...byFact.keys(),],);
      if (!decision.fits) { return { candidates: [], skips, }; }

      const prognosisOrdered: TurnCandidate[] = [];
      for (const fact of decision.order) {
        const candidate = byFact.get(fact,);
        if (candidate) { prognosisOrdered.push(candidate,); }
      }

      return { candidates: prognosisOrdered, skips, };
    }

    log()?.debug("harness candidates selected", {
      candidates: ordered.map((candidate,) => ({
        profile: candidate.profile,
        tier: candidate.tier,
        model: candidate.model,
      })),
      candidateCount: ordered.length,
      skipCount: skips.length,
      skipCodes: [...new Set(skips.map((skip,) => skip.code),),],
      usedQuality: this.quality.size > 0,
      usedCost: this.costs.size > 0 || discovered.size > 0,
    },);

    return { candidates: ordered, skips, };
  }

  /**
   * Replace the board quality table, called when the ingested rankings load.
   * @param scores - model id to normalized board score (0..1)
   */
  setBoardScores(scores: Map<string, number>,): void {
    this.quality = scores;
  }

  /**
   * Drop candidates whose honkbox catalog entry cannot accept text. One
   * cached catalog per selector. ponytail: 60s cache, no background refresh;
   * extend when catalog churn needs faster revalidation.
   * @param candidates - admitted candidates (filtered in place)
   */
  private async filterNonTextHonkbox(candidates: TurnCandidate[],): Promise<void> {
    if (candidates.length === 0) { return; }
    const baseUrl = process.env.HONKBOX_BASE_URL;
    if (!baseUrl && !this.options.honkboxModels) { return; }

    const now = this.clock();
    if (!this.honkboxCatalog || now - this.honkboxCatalog.at >= 60_000) {
      const injected = this.options.honkboxModels;
      const result = injected
        ? await injected()
        : await (await import("../honkbox/models")).discoverHonkboxModels(baseUrl!, process.env.HONKBOX_API_KEY,);

      this.honkboxCatalog = { at: now, result, };
    }

    const result = this.honkboxCatalog.result;
    if (!result.ok) { return; }
    const byModel = new Map<string, HonkboxModelRecord>();
    for (const model of result.models) {
      byModel.set(model.id, model,);
      byModel.set(model.slug, model,);
    }

    for (let index = candidates.length - 1; index >= 0; index -= 1) {
      const record = byModel.get(candidates[index]!.model,);
      if (record?.modality?.input?.includes("text",) === false) {
        candidates.splice(index, 1,);
      }
    }
  }

  /**
   * Poll the live adapter's quota surface before candidate admission: once
   * per TTL, or when the breaker tripped since the last poll. An absent or
   * unsupported report leaves the ledger as sole authority.
   * @param profile - profile name
   */
  private async pollQuota(profile: string,): Promise<void> {
    const now = this.clock();
    const trips = this.breaker.tripCount(profile,);
    const last = this.quotaPolls.get(profile,);
    if (last && now - last.at < this.quotaTtlMs && last.trips === trips) { return; }

    const adapter = this.registry.connection(profile,);
    if (!adapter) { return; }
    this.quotaPolls.set(profile, { at: now, trips, },);
    let reports: HarnessUsageReport[] | null;
    try {
      reports = await adapter.fetchUsageReports();
    } catch (error) {
      log()?.warn("harness quota poll failed — report ignored", { profile, error: String(error,), },);
      return;
    }

    this.ledger.applyUsageReports(profile, reports,);
  }

  /**
   * Run one turn with failover: walk the ordered candidates; on failure
   * record it with the breaker and rotate to the next candidate.
   * @param requirement - what the turn needs
   * @param prompt - the prompt text
   * @param factory - adapter factory for candidates not yet connected
   * @returns the attributed turn result.
   * @throws {HarnessAuthRequiredError} when an agent reports `auth_required`
   * @throws {HarnessAcpError} kind `prompt` when every candidate failed; the
   *   message names `tos_unacknowledged` / `free_tier_unacknowledged` /
   *   `model_not_allowed` / `model_not_advertised` when a denial emptied the list.
   */
  async runTurn(
    requirement: TurnRequirement,
    prompt: string,
    factory: HarnessAdapterFactory,
    options: RunTurnOptions = { connection: "shared", },
  ): Promise<AttributedTurn> {
    const threadId = options.connection === "thread" ? options.scope.threadId : undefined;
    const { candidates, skips, } = await this.walk(requirement, threadId,);
    log()?.debug("harness turn start", {
      taskType: requirement.taskType,
      profile: requirement.profile ?? null,
      model: requirement.model ?? null,
      preferredTier: requirement.preferredTier ?? null,
      thread: threadId ?? null,
      candidateCount: candidates.length,
      skipCount: skips.length,
    },);

    if (candidates.length === 0) {
      const shown = safeJsonStringify(requirement,);
      const reasons = [
        ...new Set(skips.map((skip,) => `${skip.code}:${skip.profile}${skip.reason ? ` (${skip.reason})` : ""}`),),
      ];

      const skipNote = reasons.length > 0 ? ` [${reasons.join(", ",)}]` : "";

      recordRoutingDecision({
        source: "harness-profile-selector",
        taskType: requirement.taskType,
        strategy: "harness-admission",
        policySource: "run-turn",
        candidates: [],
        skips: skips.map((skip,) => ({ id: skip.profile, reason: skip.code, })),
        outcome: "empty",
        at: new Date().toISOString(),
      },);

      throw new HarnessAcpError(
        "prompt",
        `no harness profile satisfies ${shown.ok ? shown.value : "?"}${skipNote}`,
      );
    }

    let lastError: HarnessAcpError | null = null;
    for (const candidate of candidates) {
      if (options.authorizeCandidate) { await options.authorizeCandidate(candidate,); }

      // A THREAD runs its OWN child process: the shared per-profile
      // connection is never reused across threads (it would share a process,
      // a cwd and a mount between principals).
      const scope = options.connection === "thread" ? options.scope : null;
      let adapter: HarnessAcpAdapter | undefined;
      try {
        adapter = scope
          ? await factory(candidate.profile, this.registry.config(candidate.profile,)?.command ?? [], {
            cwd: scope.root,
            thread: scope,
          },)
          : this.registry.connection(candidate.profile, requirement.worktreeRoot,) ??
            await factory(
              candidate.profile,
              this.registry.config(candidate.profile,)?.command ?? [],
              requirement.worktreeRoot ? { cwd: requirement.worktreeRoot, } : undefined,
            );

        await adapter.setModel(candidate.model,);
        const result = await adapter.prompt(prompt,);
        // The BREAKER is per profile+thread (a thread's failures never close
        // the profile for admins); the LEDGER stays shared so a budget still
        // bounds every principal that spends it.
        this.breaker.onSuccess(candidate.profile, threadId,);
        this.ledger.record(candidate.profile, result.usage?.totalTokens ?? 0,);
        log()?.debug("harness turn selected", {
          profile: candidate.profile,
          tier: candidate.tier,
          model: candidate.model,
          candidateCount: candidates.length,
        },);

        recordRoutingDecision({
          source: "harness-profile-selector",
          taskType: requirement.taskType,
          strategy: "harness-admission",
          policySource: "run-turn",
          candidates: candidates.map((c, order,) => ({ id: c.profile, model: c.model, provider: c.profile, order, })),
          skips: skips.map((skip,) => ({ id: skip.profile, reason: skip.code, })),
          winner: candidate.profile,
          outcome: "selected",
          at: new Date().toISOString(),
        },);

        return { result, profile: candidate.profile, tier: candidate.tier, model: candidate.model, };
      } catch (error) {
        if (error instanceof HarnessAcpError && error.kind === "auth_required") {
          throw new HarnessAuthRequiredError({
            profile: candidate.profile,
            flavor: this.registry.config(candidate.profile,)?.harness ?? "omp",
            reason: ACP_AUTH_REQUIRED_REASON,
          },);
        }

        lastError = error instanceof HarnessAcpError
          ? error
          : new HarnessAcpError("prompt", (error as Error).message, { cause: error, },);

        // Proven tool effects cannot be replayed by another candidate: stop
        // the rotation before the breaker or any successor adapter sees it.
        if (hasProvenSideEffects(lastError,)) { throw lastError; }

        this.breaker.onFailure(candidate.profile, threadId,);
      } finally {
        // A thread's child process belongs to the thread alone: it is closed
        // with the turn, never pooled in the shared per-profile registry.
        if (scope) { adapter?.close(); }
      }
    }

    log()?.warn("harness turn failed", {
      taskType: requirement.taskType,
      profile: requirement.profile ?? null,
      model: requirement.model ?? null,
      candidateCount: candidates.length,
      error: lastError?.message ?? "all harness candidates failed",
    },);

    recordRoutingDecision({
      source: "harness-profile-selector",
      taskType: requirement.taskType,
      strategy: "harness-admission",
      policySource: "run-turn",
      candidates: candidates.map((c, order,) => ({ id: c.profile, model: c.model, provider: c.profile, order, })),
      skips: skips.map((skip,) => ({ id: skip.profile, reason: skip.code, })),
      outcome: "failed",
      at: new Date().toISOString(),
    },);

    throw lastError ?? new HarnessAcpError("prompt", "all harness candidates failed",);
  }

  /**
   * The already-available facts prognosis needs about one admitted candidate:
   * the discovered price, whether the flavor is subscription-backed, and the
   * tokens left in the profile's daily window. Cache allocation and latency
   * have no source yet, so rules 2 and 4 stay inert at this seam.
   * @param options - the admitted candidate, discovered prices and live listing
   * @returns the prognosis view of that candidate.
   */
  private async prognosisFacts(options: {
    candidate: TurnCandidate;
    discovered: Map<string, number>;
    advertised: readonly string[];
  },): Promise<PrognosisCandidate> {
    const { candidate, discovered, advertised, } = options;
    const cfg = this.registry.config(candidate.profile,);
    const cap = cfg?.limits?.tokensPerDay;
    const used = this.ledger.snapshot().find((row,) => row.profile === candidate.profile)?.tokensInDay ?? 0;
    const free = await this.freeTierFact({
      profile: candidate.profile,
      flavor: cfg?.harness ?? "omp",
      model: candidate.model,
      advertised,
    },);

    return {
      profile: candidate.profile,
      tier: candidate.tier,
      model: candidate.model,
      costPer1kTokens: costOf(this.costs, discovered, candidate.model,),
      free,
      subscription: cfg === undefined ? undefined : providerTosGated(cfg.harness,),
      remainingTokens: cap === undefined ? null : Math.max(0, cap - used,),
    };
  }

  /**
   * The same live-advertised + published-cost free fact the prognosis seam
   * uses, shared with admission so a zero-cost id cannot slip past its ack.
   * model-discovery stays lazily loaded (see the note at the imports).
   * @param options - profile, flavor, model, live listing and whether to
   *   ignore injected cost hints (admission gates vendor facts only)
   * @returns `true` free, `false` known paid, `null` unknown.
   */
  private async freeTierFact(options: {
    profile: string;
    flavor: HarnessFlavor;
    model: string;
    advertised: readonly string[];
    publishedOnly?: boolean;
  },): Promise<boolean | null> {
    const { profile, flavor, model, advertised, } = options;
    // Lazy: keeps the provider-registry subtree out of the import-time graph.
    const { publishedCost, } = await import("./model-discovery");
    const price = options.publishedOnly === true
      ? publishedCost(model,)
      : this.costs.get(model,) ?? publishedCost(model,);

    const now = this.clock();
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

  /**
   * Advertised ids from the profile's ALREADY-OPEN connection. The probe
   * opened it; no discovery spawn is created here.
   * @param profile - profile name
   * @param root - the same worktree root the probe used
   * @returns advertised ids, or null when enumeration failed
   */
  private async advertisedIds(profile: string, root?: string,): Promise<string[] | null> {
    const adapter = this.registry.connection(profile, root,);
    if (!adapter) { return null; }
    try {
      return await adapter.enumerateModels();
    } catch (error) {
      log()?.warn("harness model enumeration failed — explicit model denied", {
        profile,
        error: String(error,),
      },);

      return null;
    }
  }
}

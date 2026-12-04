// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ProfileSelector — ordered candidate selection over probed profiles.
 *
 * Rules, in order (spec §2.3):
 *   1. capability match — tier capabilities ⊇ task requirement
 *   2. limit budget — instance-owned UsageLedger (rpm / tokensPerDay / quota)
 *   3. health — instance-owned ProfileBreaker skips open profiles
 *   4. cost — cheapest `costPer1kTokens` first among the survivors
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

import { type AcpProfileConfig, type HarnessCapability, type HarnessTierId, } from "../../config/schema/harness";
import { compareCandidateQuality, qualityScoreFor, } from "../../generation/routing/quality";
import { getChildLogger, } from "../../logger";
import { safeJsonStringify, } from "../../utils";
import { type HonkboxModelRecord, type HonkboxModelsResult, } from "../honkbox/models";
import {
  HarnessAcpError,
  type HarnessAdapterFactory,
  type HarnessTurnResult,
  type HarnessUsageReport,
} from "./adapter-types";
import {
  getHarnessAdminFileConfig,
  getHarnessAdminSettings,
  type HarnessAdminSettingsView,
  isHarnessAdminSettingsSeeded,
} from "./admin-settings";
import { ProfileBreaker, } from "./profile-breaker";
// NOTE: model-discovery loads lazily in discoveredCosts (not at module top):
// its provider-registry subtree breaks module linking when pulled into
// heavily-mocked graphs (server bootstrap tests) at import time.
import { type ProfileRegistry, } from "./profile-registry";
import { providerTosGated, } from "./provider-tos";
import { type UsageLedger, } from "./usage-ledger";

/** Logger; null-safe — the selector must work before logger init. */
const log = (): ReturnType<typeof getChildLogger> => getChildLogger("harness-acp",);

/** Skip code for a profile denied because its ToS greyzone acknowledgement is absent. */
export type HarnessDispatchSkipCode = "tos_unacknowledged" | "model_not_allowed";

/** The ToS acknowledgement skip code (stable, surfaced in zero-candidate errors). */
export const HARNESS_TOS_UNACKNOWLEDGED: HarnessDispatchSkipCode = "tos_unacknowledged";

/** The explicit-model skip code (stable, surfaced in zero-candidate errors). */
export const HARNESS_MODEL_NOT_ALLOWED: HarnessDispatchSkipCode = "model_not_allowed";

/** One profile excluded from candidate admission, with the machine-readable why. */
export interface DispatchSkip {
  /** Denied profile name. */
  profile: string;
  /** Machine-readable denial reason (distinct from capability/limit/breaker skips). */
  code: HarnessDispatchSkipCode;
}

/** Task types that default to the `good` tier; everything else goes `fast`. */
const GOOD_TIER_TASK_TYPES = new Set(["planning", "design", "review",],);

/** What the caller asks for. */
export interface TurnRequirement {
  /** Task type; defaults the tier when no explicit tier is given. */
  taskType: string;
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
}

/**
 * Compare two candidates by cost, cheapest first.
 *
 * A candidate with NO known cost ranks LAST. The old comparator subtracted
 * `Infinity - Infinity` for two unknown costs: that is NaN, and the sort spec
 * treats a NaN comparator result as +0, so the tiebreak was silently inert.
 * These branches never return NaN.
 * @param costA - the first candidate's cost, or undefined when unknown
 * @param costB - the second candidate's cost, or undefined when unknown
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

/** */
export class ProfileSelector {
  private readonly options: ProfileSelectorOptions;

  private readonly registry: ProfileRegistry;

  private readonly ledger: UsageLedger;

  private readonly breaker: ProfileBreaker;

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
   * @returns ordered candidates plus the ToS acknowledgement denials.
   */
  private async walk(
    requirement: TurnRequirement,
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

    const tiers: HarnessTierId[] = requirement.preferredTier !== undefined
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
      return { candidates: [], skips: [], };
    }

    const candidates: TurnCandidate[] = [];
    const skips: DispatchSkip[] = [];
    for (const name of this.pinnedTo(requirement,)) {
      const probe = await this.registry.ensureProbed(name,);
      if (probe.state !== "healthy") { continue; }
      const cfg = this.registry.config(name,);
      if (!cfg) { continue; }
      // Scope + ack: only subscription-backed flavors are gated; local/api
      // profiles stay ungated; an unknown flavor is fail-closed GATED
      // (BUG-tos-dispatch-guard-denies-local-api-profiles-that-the-bindin).
      if (this.tosDenied(cfg, effective,)) {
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
        if (!this.covers(tier.capabilities, requirement.needsCapabilities,)) { continue; }
        if (requirement.model !== undefined && requirement.model !== tier.model) {
          skips.push({ profile: name, code: HARNESS_MODEL_NOT_ALLOWED, },);
          continue;
        }

        await this.pollQuota(name,);
        const verdict = this.ledger.check(name, cfg.limits,);
        if (!verdict.allowed) { continue; }
        if (!this.breaker.allow(name,)) { continue; }
        candidates.push({ profile: name, tier: tierId, model: tier.model, },);
      }
    }

    await this.filterNonTextHonkbox(candidates,);

    // The price rides the DISCOVERED candidate: the harness advertised the
    // model, and the provider publishing it names a price.
    const discovered = await this.discoveredCosts(candidates,);
    candidates.sort((a, b,) =>
      (tiers.indexOf(a.tier,) - tiers.indexOf(b.tier,)) ||
      compareCandidateCost(this.costOf(discovered, a.model,), this.costOf(discovered, b.model,),) ||
      compareCandidateQuality(qualityScoreFor(this.quality, a.model,), qualityScoreFor(this.quality, b.model,),)
    );

    return { candidates, skips, };
  }

  /**
   * The prices the DISCOVERED models carry: the models the candidate profiles
   * advertise, priced from the provider registry — one projection per
   * profile, so a profile's advertised list is priced once per turn.
   * @param candidates - the admitted candidates
   * @returns model id to USD per 1k tokens (absent when unknown).
   */
  private async discoveredCosts(candidates: TurnCandidate[],): Promise<Map<string, number>> {
    // Lazy: keeps the provider-registry subtree out of this module's
    // import-time graph (see NOTE at the imports); cached after first load.
    const { listedHarnessModels, toRoutableCandidates, } = await import("./model-discovery");
    const prices = new Map<string, number>();
    const profiles = [...new Set(candidates.map((candidate,) => candidate.profile),),];
    for (const profile of profiles) {
      const probe = await this.registry.ensureProbed(profile,);
      const cfg = this.registry.config(profile,);
      if (!cfg) { continue; }

      const entries = listedHarnessModels({ profile: cfg, models: probe.models, },);
      for (const candidate of toRoutableCandidates(entries,)) {
        if (candidate.costPer1kTokens !== undefined) { prices.set(candidate.model, candidate.costPer1kTokens,); }
      }
    }

    return prices;
  }

  /**
   * A candidate's price: a caller-supplied price wins over the discovered one.
   * @param discovered - the prices the discovered candidates carry
   * @param model - the candidate's model id
   * @returns USD per 1k tokens, or undefined when unknown.
   */
  private costOf(discovered: Map<string, number>, model: string,): number | undefined {
    return this.costs.get(model,) ?? discovered.get(model,);
  }

  /**
   * The profiles this requirement may run on: the pinned one (the isolation
   * gate's allowlist) or every configured profile.
   * @param requirement - what the turn needs
   * @returns the profile names to consider.
   */
  private pinnedTo(requirement: TurnRequirement,): string[] {
    const names = this.registry.names();
    return requirement.profile === undefined
      ? names
      : names.filter((name,) => name === requirement.profile);
  }

  /**
   * Whether admission for this profile requires a ToS greyzone
   * acknowledgement and none is in force. Acknowledgement source: the
   * effective admin-settings view (override acks win); a profile absent
   * from the seeded view falls back to its file flag — last-known-good,
   * never an implicit true (no-downgrade AC).
   * @param cfg - the profile's file config
   * @param effective - the effective admin-settings view, or null while the
   *   store is unseeded (file-config fallback)
   * @returns true when the profile must be denied with `tos_unacknowledged`.
   */
  private tosDenied(cfg: AcpProfileConfig, effective: HarnessAdminSettingsView | null,): boolean {
    const viewProfile = effective?.profiles.find((p,) => p.name === cfg.name);
    const acknowledged = viewProfile?.tosGrayzoneAcknowledged ?? cfg.tosGrayzoneAcknowledged === true;
    return providerTosGated(cfg.harness,) && !acknowledged;
  }

  /**
   * Run one turn with failover: walk the ordered candidates; on failure
   * record it with the breaker and rotate to the next candidate.
   * @param requirement - what the turn needs
   * @param prompt - the prompt text
   * @param factory - adapter factory for candidates not yet connected
   * @returns the attributed turn result.
   * @throws {HarnessAcpError} kind `prompt` when every candidate failed; the
   * message names `tos_unacknowledged` / `model_not_allowed` when a denial emptied the list.
   */
  async runTurn(
    requirement: TurnRequirement,
    prompt: string,
    factory: HarnessAdapterFactory,
  ): Promise<AttributedTurn> {
    const { candidates, skips, } = await this.walk(requirement,);
    if (candidates.length === 0) {
      const shown = safeJsonStringify(requirement,);
      const reasons = [...new Set(skips.map((skip,) => `${skip.code}:${skip.profile}`),),];
      const skipNote = reasons.length > 0 ? ` [${reasons.join(", ",)}]` : "";

      throw new HarnessAcpError(
        "prompt",
        `no harness profile satisfies ${shown.ok ? shown.value : "?"}${skipNote}`,
      );
    }

    let lastError: HarnessAcpError | null = null;
    for (const candidate of candidates) {
      let adapter = this.registry.connection(candidate.profile,);
      try {
        adapter ??= await factory(candidate.profile, this.registry.config(candidate.profile,)?.command ?? [],);
        await adapter.setModel(candidate.model,);
        const result = await adapter.prompt(prompt,);
        this.breaker.onSuccess(candidate.profile,);
        this.ledger.record(candidate.profile, result.usage?.totalTokens ?? 0,);
        return { result, profile: candidate.profile, tier: candidate.tier, model: candidate.model, };
      } catch (error) {
        lastError = error instanceof HarnessAcpError
          ? error
          : new HarnessAcpError("prompt", (error as Error).message, { cause: error, },);

        this.breaker.onFailure(candidate.profile,);
      }
    }

    throw lastError ?? new HarnessAcpError("prompt", "all harness candidates failed",);
  }

  /**
   * Whether the tier's capabilities cover the requirement.
   * @param have - tier capabilities
   * @param need - required capabilities
   * @returns true when every required capability is present.
   */
  private covers(have: HarnessCapability[] | undefined, need: HarnessCapability[],): boolean {
    return need.every((c,) => have?.includes(c,) ?? false);
  }

  private readonly costs: Map<string, number>;

  private quality: Map<string, number>;

  private readonly quotaTtlMs: number;

  private readonly clock: () => number;

  private readonly quotaPolls = new Map<string, { at: number; trips: number }>();

  private honkboxCatalog: { at: number; result: HonkboxModelsResult } | null = null;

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
}

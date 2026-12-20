// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ProfileSelector type surface — turn requirement/candidate shapes, skip
 * codes and selector options. Split from `profile-selector.ts` (size gate):
 * pure declarations live here, orchestration stays in the selector, which
 * re-exports everything below so existing imports are unchanged.
 */
import { type HarnessCapability, type HarnessTierId, } from "../../config/schema/harness";
import type { GradingCharacteristicRow, } from "../../models/grading-shadow";
import type { HonkboxEndpoint, } from "../honkbox/endpoint";
import type { HonkboxModelsResult, } from "../honkbox/models";
import {
  type HarnessEffortLevel,
  type HarnessTurnResult,
  type ThreadSpawnScope,
} from "./adapter-types";
import { type PrognosisTask, } from "./budget-prognosis";
import { FREE_TIER_UNACKNOWLEDGED, } from "./free-tier-tos";
import { type ProfileBreaker, } from "./profile-breaker";
import { type ProfileRegistry, } from "./profile-registry";
import { type UsageLedger, } from "./usage-ledger";

/** Skip code for a profile denied because its ToS greyzone acknowledgement is absent. */
export type HarnessDispatchSkipCode =
  | "tos_unacknowledged"
  | "free_tier_unacknowledged"
  | "model_not_allowed"
  | "quota_exhausted"
  | "rpm_exceeded"
  | "token_cap_exceeded";

/** The ToS acknowledgement skip code (stable, surfaced in zero-candidate errors). */
export const HARNESS_TOS_UNACKNOWLEDGED: HarnessDispatchSkipCode = "tos_unacknowledged";

/** The free-tier ToS skip code (same constant the pure gate denies with). */
export const HARNESS_FREE_TIER_UNACKNOWLEDGED: HarnessDispatchSkipCode = FREE_TIER_UNACKNOWLEDGED;

/** The explicit-model skip code (stable, surfaced in zero-candidate errors). */
export const HARNESS_MODEL_NOT_ALLOWED: HarnessDispatchSkipCode = "model_not_allowed";

/** One profile excluded from candidate admission, with the machine-readable why. */
export interface DispatchSkip {
  /** Denied profile name. */
  profile: string;
  /** Machine-readable denial reason (distinct from capability/limit/breaker skips). */
  code: HarnessDispatchSkipCode;
  /** Actionable detail for an explicit-model denial, when one exists. */
  reason?: string;
}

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
    /** Counts one client-side ACP request against the caller's budget; null allows it. */
    countRequest?: (tool: string,) => string | null;
  }
  | {
    connection: "thread";
    scope: ThreadSpawnScope;
    /** Pre-execution candidate admission; a denial propagates unchanged. */
    authorizeCandidate?: (candidate: TurnCandidate,) => Promise<void> | void;
    /** Counts one client-side ACP request against the caller's budget. */
    countRequest?: (tool: string,) => string | null;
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
  /** Reasoning-effort level the turn requests; absent = the harness's own default. */
  effort?: HarnessEffortLevel;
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
  /**
   * Honkbox endpoint resolver (config-file first, env fallback inside the
   * production wiring); omitted keeps the env-only read.
   */
  honkboxEndpoint?: () => Promise<HonkboxEndpoint | undefined>;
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

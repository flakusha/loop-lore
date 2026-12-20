// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 280

/**
 * Model router — order candidates for one request by explicit task signal.
 *
 * `route()` is pure — no network, no clock, no randomness — apart from the
 * `round-robin` cursor, which is the only state it touches. Every other
 * strategy yields the same order for the same input, so a route is
 * reproducible and testable. Metadata gaps (no cost, no latency) are
 * "unknown", never an error — an unannotated model still serves, it just
 * sorts last among equals.
 *
 * `capability-match` is the default because it is a no-op for candidates that
 * carry no cost/latency annotations: with nothing to score, every candidate
 * keeps its input order, which is the pre-routing behaviour.
 */
import { getChildLogger, } from "../../logger";
import type { GradingCharacteristicRow, } from "../../models/grading-shadow";
import { rankByCharacteristics, } from "./characteristics";
import { deriveCostPer1kTokens, type PricingPer1M, } from "./provider-pricing";
import { QUALITY_PRIOR, } from "./quality";
import type { GenerationRoutingConfig, ModelRoutingStrategy, RoutingConstraints, } from "./routing-config";
import type { TaskCapability, TaskSignal, } from "./task-signal";

/** A routable model. Deliberately local to the router — no DB type leaks in. */
export interface RoutableModel {
  /** Provider instance name (registry key). */
  name: string;
  /** Model id within the provider. */
  model: string;
  /** Which provider capabilities the model exposes. */
  capabilities: Partial<Record<TaskCapability, boolean>>;
  /** USD per 1k tokens. Absent = unknown. */
  costPer1kTokens?: number;
  /** Per-model $/1M components; derives the compared cost when costPer1kTokens is absent. Absent = unknown. */
  pricingPer1M?: PricingPer1M;
  /** Mean latency in ms. Absent = unknown. */
  avgLatencyMs?: number;
  /** Total context window in tokens. Absent = unknown. */
  contextWindow?: number;
  /** Max tokens the model can emit. Absent = unknown. */
  maxOutputTokens?: number;
  /** Normalized board quality (0..1, higher is better). Absent = prior. */
  quality?: number;
  /** Cached input tokens from a previous call. Soft preference only. */
  cachedInputTokens?: number;
}

/** A candidate rejected by a hard request constraint (for observability). */
export interface RouteSkip {
  id: string;
  reason: string;
}

/** Ordered route: first attempt, then the fallback chain. */
export interface RouteResult<T extends RoutableModel = RoutableModel,> {
  primary: T | null;
  fallbacks: T[];
  /** Fail-closed refusal reason when constraints excluded every candidate. */
  reason?: "routing_constraints_excluded_all";
  /** Constraint-rejected candidates; absent when no constraint excluded one. */
  skips?: RouteSkip[];
}

/** Per-call injections. The router never fetches a catalog itself. */
export interface RouteOptions {
  /** Injected shadow-grading catalog; absent means no advisory influence. */
  catalog?: readonly GradingCharacteristicRow[];
  /** Injected clock for catalog staleness; defaults to wall clock. */
  now?: number;
}
/** Strategies, in declaration order. `capability-match` is the no-op default. */
export const ROUTING_STRATEGIES: ModelRoutingStrategy[] = [
  "capability-match",
  "cheapest",
  "fastest",
  "highest-quality",
  "round-robin",
];

/** Last known cache residency per (provider, model), bounded to a small map. */
const CACHE_HINT_CAP = 256;
const cacheHints = new Map<string, number>();

/**
 * Remember a provider-side prompt-cache hit for a later route. Absent, zero
 * and malformed counts stay neutral: they are not a preference against the
 * provider.
 * @param provider - provider instance name
 * @param model - model id
 * @param cachedInputTokens - cached input tokens from the completed call
 */
export function noteCachedInputTokens(
  provider: string,
  model: string,
  cachedInputTokens: number | undefined,
): void {
  if (
    typeof cachedInputTokens !== "number" || !Number.isFinite(cachedInputTokens,) ||
    cachedInputTokens <= 0
  ) { return; }

  const key = `${provider}\u0000${model}`;
  if (!cacheHints.has(key,) && cacheHints.size >= CACHE_HINT_CAP) { return; }
  cacheHints.set(key, cachedInputTokens,);
}

/**
 * The last known cache hit count, or undefined when nothing was observed.
 * @param provider - provider instance name
 * @param model - model id
 * @returns cached input tokens, or undefined (never a fabricated zero)
 */
export function cachedInputTokensFor(provider: string, model: string,): number | undefined {
  return cacheHints.get(`${provider}\u0000${model}`,);
}

/**
 * Record cascade affinity: the provider/model that just served a turn
 * likely holds the shared prompt prefix for the next cascade/chat turn,
 * even when it reported no measured cache hits (first-turn cache
 * creation is unreported by many providers). Floors the hint at 1 token
 * ONLY when no measured hint exists — a real measured hit always wins.
 * @param provider - provider instance name
 * @param model - model id
 */
export function noteCascadeAffinity(provider: string, model: string,): void {
  if (cachedInputTokensFor(provider, model,) === undefined) {
    noteCachedInputTokens(provider, model, 1,);
  }
}

/** Drop remembered hints. Test seam for isolated suites. */
export function clearCachedInputTokens(): void {
  cacheHints.clear();
}

/**
 * Rank candidates for one signal. `rrOffset` is a per-instance counter used
 * only by `round-robin`; every other strategy ignores it, so routing stays
 * deterministic for a fixed counter value.
 */
function isKnownStrategy(strategy: string,): strategy is ModelRoutingStrategy {
  return (ROUTING_STRATEGIES as readonly string[]).includes(strategy,);
}

/**
 * Fail-closed normalization for a routing config: unknown strategies degrade
 * to `capability-match`, the no-op default, with a warning — never a throw,
 * never a silently-misrouted dispatch. The JSON-schema `strategy` field is a
 * plain string (no enum), so a typo in hand-edited config reaches this
 * constructor unchecked.
 */
function normalizeRoutingConfig(
  config?: GenerationRoutingConfig,
): GenerationRoutingConfig | undefined {
  if (!config) { return undefined; }
  const valid = isKnownStrategy(config.strategy,) &&
    (config.rules ?? []).every((rule,) => isKnownStrategy(rule.strategy,));

  if (valid) { return config; }
  getChildLogger("model-router",)?.warn(
    "Unknown model routing strategy; failing closed to capability-match",
    { strategy: config.strategy, },
  );

  return {
    ...config,
    strategy: isKnownStrategy(config.strategy,) ? config.strategy : "capability-match",
    rules: config.rules?.map((rule,) =>
      isKnownStrategy(rule.strategy,) ? rule : { ...rule, strategy: "capability-match", }
    ),
  };
}

/** Resolve request constraints; signal fields override config fields. */
function resolveConstraints(
  config: GenerationRoutingConfig | undefined,
  signal: TaskSignal | null | undefined,
): RoutingConstraints | undefined {
  const maxCostPer1kTokens = signal?.maxCostPer1kTokens ?? config?.maxCostPer1kTokens;
  const allowProviders = signal?.allowProviders ?? config?.allowProviders;
  const denyProviders = signal?.denyProviders ?? config?.denyProviders;
  if (
    maxCostPer1kTokens === undefined && allowProviders === undefined && denyProviders === undefined
  ) { return undefined; }

  return { maxCostPer1kTokens, allowProviders, denyProviders, };
}

/** True when a config or request signal carries any hard routing constraint. */
export function hasRoutingConstraints(
  config: GenerationRoutingConfig | undefined,
  signal: TaskSignal | null | undefined,
): boolean {
  return resolveConstraints(config, signal,) !== undefined;
}

export class ModelRouter {
  private rrOffset = 0;

  /**
   * @param config - `config.generation.routing`; absent = capability-match with no rules.
   * Unknown strategies fail closed to `capability-match` (with a warning).
   */
  constructor(private readonly config?: GenerationRoutingConfig,) {
    this.config = normalizeRoutingConfig(config,);
  }

  /**
   * Order candidates for a signal: `{ primary, fallbacks }`. Never throws —
   * an empty candidate set yields a null primary.
   * @param signal - classified work; a null signal keeps input order unless config constraints apply.
   * @param candidates - models eligible to serve it, most-preferred first.
   * @param options - injected catalog and clock for the advisory tie-break.
   * @returns Ordered primary + fallbacks.
   */
  route<T extends RoutableModel,>(
    signal: TaskSignal | null,
    candidates: T[],
    options: RouteOptions = {},
  ): RouteResult<T> {
    if (candidates.length === 0) {
      return { primary: null, fallbacks: [], };
    }

    const constraints = resolveConstraints(this.config, signal,);
    if (!signal && !constraints) {
      return { primary: candidates[0] ?? null, fallbacks: candidates.slice(1,), };
    }

    // Fail-open: only an explicit `false` disqualifies a candidate. An
    // unannotated provider still serves, because dropping it would leave a
    // model-less caller with no route at all. Explicit request constraints
    // are hard gates: they filter before any strategy sort.
    const constraintSkips: RouteSkip[] = [];
    let otherGatePassed = false;
    const eligible = candidates.filter((c,) => {
      let constraintRejection: string | undefined;
      if (constraints) {
        if (constraints.allowProviders !== undefined && !constraints.allowProviders.includes(c.name,)) {
          constraintRejection = "provider_not_allowed";
        } else if (constraints.denyProviders?.includes(c.name,)) {
          constraintRejection = "provider_denied";
        } else if (constraints.maxCostPer1kTokens !== undefined) {
          const cap = constraints.maxCostPer1kTokens;
          const cost = c.costPer1kTokens;
          if (
            typeof cost !== "number" || !Number.isFinite(cost,) || !Number.isFinite(cap,) || cost > cap
          ) {
            constraintRejection = "cost_above_max";
          }
        }

        if (constraintRejection !== undefined) {
          constraintSkips.push({ id: c.name, reason: constraintRejection, },);
        }
      }

      if (signal) {
        for (const capability of signal.requiresCapabilities ?? []) {
          if (c.capabilities[capability] === false) { return false; }
        }

        if (
          signal.estimatedTokens !== undefined && c.contextWindow !== undefined &&
          !(signal.estimatedTokens <= c.contextWindow)
        ) { return false; }
      }

      otherGatePassed = true;
      return constraintRejection === undefined;
    },);

    if (eligible.length === 0) {
      const skips = constraintSkips.length > 0 ? { skips: constraintSkips, } : {};
      if (constraintSkips.length > 0 && otherGatePassed) {
        return { primary: null, fallbacks: [], reason: "routing_constraints_excluded_all", ...skips, };
      }

      return { primary: null, fallbacks: [], ...skips, };
    }

    // Tier 6: advisory tie-break after every hard gate, before static policy.
    // The catalog is injected; no DB or provider call happens in route().
    const advisory = signal && this.config?.characteristicTieBreak === true
      ? rankByCharacteristics(eligible, {
        rows: options.catalog ?? [],
        now: options.now ?? Date.now(),
        signal,
        identity: (model,) => ({ provider: model.name, model: model.model, }),
      },)
      : undefined;

    const pool = advisory?.order ?? eligible;

    const rule = signal
      ? this.config?.rules?.find((r,) => r.taskType === signal.taskType)
      : undefined;

    let strategy = rule?.strategy ?? this.config?.strategy ?? "capability-match";
    // Urgency weights by TaskSignal (Slice 6): with no rule and no
    // reordering strategy configured, interactive turns go fastest-first
    // and auto-gen cheapest-first. Unknown price/latency sorts last via
    // the existing Infinity fallbacks — never excluded.
    if (signal && !rule && strategy === "capability-match") {
      if (signal.taskType === "interactive-turn") { strategy = "fastest"; }
      else if (signal.taskType === "auto-gen") { strategy = "cheapest"; }
    }

    let ordered: T[];
    if (strategy === "round-robin") {
      const offset = this.rrOffset % pool.length;
      // The cursor is the only state `route()` touches, so it advances here
      // and nowhere else: every other strategy must leave it alone.
      this.rrOffset++;
      ordered = pool.slice(offset,).concat(pool.slice(0, offset,),);
    } else {
      ordered = pool
        .map((model, index,) => ({
          model,
          index,
          advisoryScore: advisory?.scores.get(model,) ?? 0,
          // Unknown metadata sorts last among equals.
          score: strategy === "cheapest"
            ? model.costPer1kTokens ?? deriveCostPer1kTokens(model.pricingPer1M,) ?? Number.POSITIVE_INFINITY
            : strategy === "fastest"
            ? model.avgLatencyMs ?? Number.POSITIVE_INFINITY
            : strategy === "highest-quality"
            ? -(model.quality ?? QUALITY_PRIOR)
            : 0,
        }))
        .sort((a, b,) => {
          if (a.advisoryScore !== b.advisoryScore) { return b.advisoryScore - a.advisoryScore; }
          if (a.score !== b.score) { return a.score - b.score; }
          const aCache = a.model.cachedInputTokens ?? 0;
          const bCache = b.model.cachedInputTokens ?? 0;
          return bCache - aCache || a.index - b.index;
        },)
        .map((entry,) => entry.model);
    }

    const primary = ordered[0] ?? null;
    const rest = ordered.slice(1,);
    const cap = this.config?.fallbacks;
    const fallbacks = cap === undefined ? rest : rest.slice(0, cap,);
    return constraintSkips.length > 0
      ? { primary, fallbacks, skips: constraintSkips, }
      : { primary, fallbacks, };
  }
}

// True when the policy can change an order. The default — `capability-match`
// with no rules and no fallback cap — is the pre-routing behaviour, so running
// it would only add the eligibility filter (dropping a fallback that declares a
// required capability `false`) to every dispatch. Routing was never asked to
// change which providers are eligible.
export function routingReorders(config?: GenerationRoutingConfig,): boolean {
  if (config === undefined) { return false; }
  return config.strategy !== "capability-match" ||
    (config.rules?.length ?? 0) > 0 || config.fallbacks !== undefined ||
    config.characteristicTieBreak === true ||
    config.maxCostPer1kTokens !== undefined || config.allowProviders !== undefined ||
    config.denyProviders !== undefined;
}

// The router every production dispatch shares, keyed on the routing config it
// was built from. A router per call would reset its round-robin cursor to 0 on
// every dispatch, so `round-robin` would only ever rotate in a test that reuses
// one instance. The key is the config object itself: a config reload yields a new
// one, which rebuilds the router (restarting the rotation) instead of routing
// against a policy that is no longer configured.
let shared: { routing: GenerationRoutingConfig | undefined; router: ModelRouter } | undefined;

export function sharedRouter(routing?: GenerationRoutingConfig,): ModelRouter {
  if (shared === undefined || shared.routing !== routing) {
    shared = { routing, router: new ModelRouter(routing,), };
  }

  return shared.router;
}

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Metadata-only routing decision records.
 *
 * Default OFF behind LOOP_LORE_ROUTING_DECISION_OBSERVABILITY=1. Bounded
 * in-memory ring buffer; no prompt/content/secret/tool args/commands/errors.
 */

import type { GenerationRoutingConfig, ModelRoutingStrategy, } from "./routing-config";
import type { TaskSignal, } from "./task-signal";

/** Env kill-switch for routing decision observability. */
export const ROUTING_DECISION_OBSERVABILITY_ENV = "LOOP_LORE_ROUTING_DECISION_OBSERVABILITY";

/** Maximum retained decision records. */
export const ROUTING_DECISION_RECORD_LIMIT = 200;

/** Routing decision source. */
export type RoutingDecisionSource = "generation-failover" | "harness-profile-selector";

/** Candidate metadata captured for a routing decision. */
export interface RoutingDecisionCandidate {
  /** Candidate id/name (provider name or profile). */
  id: string;
  /** Model id when known. */
  model?: string;
  /** Provider name when known. */
  provider?: string;
  /** Score/ordering metadata available at decision time. */
  score?: number;
  /** Stable position after ordering/filtering when relevant. */
  order?: number;
}

/** Skip/filter reason metadata. */
export interface RoutingDecisionSkip {
  /** Candidate id/name when known. */
  id?: string;
  /** Machine-readable reason code. */
  reason: string;
}

/** Metadata-only routing decision record. */
export interface RoutingDecisionRecord {
  /** Decision source. */
  source: RoutingDecisionSource;
  /** Signal task type when known. */
  taskType?: string;
  /** Routing strategy/policy source label. */
  strategy?: ModelRoutingStrategy | "config-order" | "harness-admission";
  /** Policy source detail (config/rule/default). */
  policySource?: string;
  /** Candidate ids/models/providers considered (metadata only). */
  candidates: RoutingDecisionCandidate[];
  /** Ordering/score metadata available. */
  scores?: Record<string, number>;
  /** Filter/skip reasons. */
  skips: RoutingDecisionSkip[];
  /** Winner candidate id when selected. */
  winner?: string;
  /** Outcome/status. */
  outcome: "selected" | "empty" | "not-consulted" | "failed";
  /** ISO timestamp. */
  at: string;
}

const ring: RoutingDecisionRecord[] = [];

/**
 * Whether routing decision observability is enabled.
 * @param env - environment source
 * @returns true when explicitly enabled
 */
export function routingDecisionObservabilityEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[ROUTING_DECISION_OBSERVABILITY_ENV] === "1";
}

/**
 * Record a metadata-only routing decision when enabled.
 * @param record - decision record
 * @param env - environment source
 */
export function recordRoutingDecision(
  record: RoutingDecisionRecord,
  env: Record<string, string | undefined> = process.env,
): void {
  if (!routingDecisionObservabilityEnabled(env,)) { return; }
  ring.push(record,);
  if (ring.length > ROUTING_DECISION_RECORD_LIMIT) {
    ring.splice(0, ring.length - ROUTING_DECISION_RECORD_LIMIT,);
  }
}

/**
 * Read retained routing decision records.
 * @returns copy of records in insertion order
 */
export function getRoutingDecisions(): RoutingDecisionRecord[] {
  return ring.map((record,) => ({
    ...record,
    candidates: record.candidates.map((candidate,) => ({ ...candidate, })),
    skips: record.skips.map((skip,) => ({ ...skip, })),
    scores: record.scores ? { ...record.scores, } : undefined,
  }));
}

/** Clear retained routing decision records. Test seam. */
export function clearRoutingDecisions(): void {
  ring.length = 0;
}

function hasConstraintFields(
  value: { maxCostPer1kTokens?: number; allowProviders?: string[]; denyProviders?: string[] } | undefined,
): boolean {
  return value !== undefined &&
    (value.maxCostPer1kTokens !== undefined || value.allowProviders !== undefined ||
      value.denyProviders !== undefined);
}

/**
 * Describe routing policy source for a generation routing config.
 * @param config - routing config
 * @param signal - task signal
 * @returns policy source label
 */
export function routingPolicySource(
  config: GenerationRoutingConfig | undefined,
  signal: TaskSignal | undefined,
): string {
  if (hasConstraintFields(signal,)) { return "request-constraints"; }
  if (hasConstraintFields(config,)) { return "config-constraints"; }
  if (!signal || !config) { return "none"; }
  const hasRule = config.rules?.some((rule,) => rule.taskType === signal.taskType) ?? false;
  if (hasRule) { return "task-rule"; }
  if (config.strategy) { return "strategy"; }
  return "default";
}

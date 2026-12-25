// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * AUX candidate resolution, model-level expansion, and telemetry ordering.
 *
 * Extracted from runner.ts (Item 8) so the runner stays within budget:
 * - Role resolution yields provider/model pairs (classifier chain or a
 *   single explicit role).
 * - Expansion (unpinned only) fans each resolved pair out to per-model
 *   candidates within its instance via the registry FailoverEntry shape
 *   (buildFailoverList): the model-less instance-default entry carries
 *   the resolved model, each non-default `models` key becomes
 *   `{ name, model }`. Instances exposing no `models` list keep exactly
 *   the resolved candidate — role resolution alone yields fixed single
 *   models, so there is nothing to expand there.
 * - Ordering reuses the Slice 7 aux telemetry scorer (performed
 *   success/failure + latency from `aux.call` rows, keyed provider|model).
 */
import type { Kysely, } from "kysely";
import { type ResolvedModelRole, resolveModelRole, } from "../admin/model-roles";
import type { Config, } from "../config/schema";
import { ModelRole, } from "../db/enums-core";
import type { DB, } from "../db/schema";
import { buildFailoverList, } from "../generation/providers/registry";
import { safeJsonParse, } from "../utils";
import { AUX_CLASSIFICATION_TASKS, } from "./template-registry";
import type { AuxTaskName, } from "./types";

const AUX_TELEMETRY_EVENT = "aux.call";
const TELEMETRY_LOOKBACK = 200;

/** One dispatchable aux candidate (a resolved role, or a per-call model pin). */
export interface AuxCandidate {
  /** Registry provider name (also the pool member name). */
  name: string;
  model: string;
  role: ModelRole;
  source: ResolvedModelRole["source"];
}

/**
 * Resolve the ordered candidate list for an AUX call.
 *
 * Explicit opts.role wins (single candidate — role pin bypasses scoring).
 * Otherwise classifier-preferring tasks (per the task registry's
 * `preferClassifier`) try the configured classifier role first, then the
 * auxiliary role. Duplicates by provider|model collapse to the first entry.
 * @param task - Name of the calling task
 * @param explicitRole - Caller-provided role, if any
 * @param config - Application config
 * @param db - Kysely instance
 * @returns admitted-shape candidates in preference order (possibly empty)
 */
export async function resolveAuxCandidates(
  task: AuxTaskName,
  explicitRole: ModelRole | undefined,
  config: Config,
  db: Kysely<DB>,
): Promise<AuxCandidate[]> {
  const resolved: ResolvedModelRole[] = [];
  if (explicitRole !== undefined) {
    const role = await resolveModelRole(explicitRole, config, db,);
    if (role) { resolved.push(role,); }
  } else {
    if (AUX_CLASSIFICATION_TASKS[task].preferClassifier) {
      try {
        const classifier = await resolveModelRole(ModelRole.Classifier, config, db,);
        if (classifier && classifier.source !== "default") {
          resolved.push(classifier,);
        }
      } catch {
        // Unconfigured classifier — fall through to auxiliary
      }
    }

    const auxiliary = await resolveModelRole(ModelRole.Auxiliary, config, db,);
    if (auxiliary) { resolved.push(auxiliary,); }
  }

  const seen = new Set<string>();
  const candidates: AuxCandidate[] = [];
  for (const role of resolved) {
    if (!role.provider || !role.model) { continue; }
    const key = `${role.provider}\u0000${role.model}`;
    if (seen.has(key,)) { continue; }
    seen.add(key,);
    candidates.push({ name: role.provider, model: role.model, role: role.role, source: role.source, },);
  }

  return candidates;
}

/**
 * Expand each candidate to per-model candidates within its resolved
 * instance (Item 8). Reuses the registry per-model entry shape:
 * `buildFailoverList(name, config)` yields the model-less
 * instance-default entry plus one `{ name, model }` entry per
 * non-default `models` key; the default entry carries this candidate's
 * resolved model, so the role's model stays first absent telemetry.
 * Instances with no `models` list (or unregistered providers) keep the
 * single resolved candidate unchanged. Never call for per-call
 * provider/model pins — a pin dispatches exactly its own model.
 * @param candidates - role-resolved candidates in preference order
 * @param config - application config (instance `models` maps live here)
 * @returns expanded candidates, deduplicated by provider|model (first wins)
 */
export function expandAuxCandidates(
  candidates: readonly AuxCandidate[],
  config: Config,
): AuxCandidate[] {
  const seen = new Set<string>();
  const expanded: AuxCandidate[] = [];
  for (const candidate of candidates) {
    const entries = buildFailoverList(candidate.name, config,).filter((e,) => e.name === candidate.name);
    const models = entries.length > 0
      ? entries.map((e,) => e.model ?? candidate.model)
      : [candidate.model,];

    for (const model of models) {
      const key = `${candidate.name}\u0000${model}`;
      if (seen.has(key,)) { continue; }
      seen.add(key,);
      expanded.push({ ...candidate, model, },);
    }
  }

  return expanded;
}

interface TelemetryStats {
  successes: number;
  total: number;
  latencyMsSum: number;
  latencyMsCount: number;
}

/**
 * Order candidates by recent per-task telemetry (Slice 7): best recent
 * success rate first, then lowest average latency. Candidates with no
 * telemetry keep their relative order after scored ones. Any read failure
 * (missing table in stubs) leaves the order untouched — aux never breaks
 * its triggering turn over a ranking query.
 * @param task - aux task name telemetry is keyed by
 * @param candidates - pool-admitted candidates
 * @param db - Kysely instance
 * @returns reordered candidates
 */
export async function orderByRecentTelemetry(
  task: AuxTaskName,
  candidates: AuxCandidate[],
  db: Kysely<DB>,
): Promise<AuxCandidate[]> {
  if (candidates.length < 2) { return candidates; }
  const stats = new Map<string, TelemetryStats>();
  try {
    const rows = await db
      .selectFrom("telemetry_events",)
      .select("event_data",)
      .where("event_type", "=", AUX_TELEMETRY_EVENT,)
      .orderBy("created_at", "desc",)
      .limit(TELEMETRY_LOOKBACK,)
      .execute();

    for (const row of rows) {
      const parsed = safeJsonParse<Record<string, unknown>>(row.event_data,);
      const data = parsed.ok ? parsed.value : null;

      if (!data || typeof data !== "object" || data.task !== task) { continue; }
      const key = `${String(data.provider,)}\u0000${String(data.model,)}`;
      const entry = stats.get(key,) ?? { successes: 0, total: 0, latencyMsSum: 0, latencyMsCount: 0, };
      entry.total += 1;
      if (data.success === true) {
        entry.successes += 1;
        if (typeof data.latencyMs === "number") {
          entry.latencyMsSum += data.latencyMs;
          entry.latencyMsCount += 1;
        }
      }

      stats.set(key, entry,);
    }
  } catch {
    return candidates;
  }

  if (stats.size === 0) { return candidates; }

  const rank = (c: AuxCandidate,): { known: boolean; rate: number; latency: number } => {
    const s = stats.get(`${c.name}\u0000${c.model}`,);
    if (!s || s.total === 0) { return { known: false, rate: 0, latency: Number.POSITIVE_INFINITY, }; }
    return {
      known: true,
      rate: s.successes / s.total,
      latency: s.latencyMsCount > 0 ? s.latencyMsSum / s.latencyMsCount : Number.POSITIVE_INFINITY,
    };
  };

  const decorated = candidates.map((candidate, index,) => {
    return { candidate, index, rank: rank(candidate,), };
  },);

  decorated.sort((a, b,) => {
    if (a.rank.known !== b.rank.known) { return a.rank.known ? -1 : 1; }
    if (a.rank.rate !== b.rank.rate) { return b.rank.rate - a.rank.rate; }
    if (a.rank.latency !== b.rank.latency) { return a.rank.latency - b.rank.latency; }
    return a.index - b.index;
  },);

  return decorated.map((entry,) => entry.candidate);
}

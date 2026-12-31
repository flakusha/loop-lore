// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 280
// Cohesive model-discovery module: live/static union and capability enrichment are one surface.

/**
 * Model discovery + capability enrichment
 * (TASK-model-discovery-capability-enrichment, epic-external-harness-acp).
 *
 * Answers "which models does each configured harness profile offer?"
 * without ever spawning a binary: live answers come only from EXISTING
 * adapter connections (`ProfileRegistry.connection()`, present once a
 * probe or dispatch succeeded); every other profile degrades to what
 * static config knows (its tier models + flavor). Live vs static is a
 * discriminated union, so consumers can tell harness-verified ids from
 * configured-only guesses.
 *
 * Enrichment merges the static capability table
 * (`src/admin/model-capabilities.ts`) onto each id — context window,
 * max output, modalities, tool/vision/thinking — read-only, never written
 * back. Model ids are `provider/id` strings, so the prefix is the table's
 * provider key and the remainder its model key (a prefix-less id keys on
 * the profile's flavor).
 *
 * Epic guardrails honored here: no credential reads, no permission-queue
 * interaction, no spawn-for-listing, fail-soft per profile (one profile's
 * failure never throws and never affects the others).
 */

import type { Kysely, } from "kysely";
import { resolveModelCapabilities, } from "../../admin/model-capabilities";
import { type AcpProfileConfig, HARNESS_TIERS, type HarnessFlavor, } from "../../config/schema/harness";
import type { DB, } from "../../db/schema";
import { listProviders, } from "../../generation/providers/registry";
import type { RoutableModel, } from "../../generation/routing/router";
import type { TaskCapability, } from "../../generation/routing/task-signal";
import { getChildLogger, } from "../../logger";
import { asError, } from "../../utils";
import { toDate, } from "../../utils/date";
import type { HarnessAcpAdapter, } from "./adapter-types";
import { type FreeTierObservation, resolveFreeTier, } from "./free-tier";
import { confirmedModelCost, } from "./model-freshness";
import type { HarnessRuntime, } from "./runtime";

/** Logger; null-safe — discovery may run beside boot. */
const log = (): ReturnType<typeof getChildLogger> => getChildLogger("harness-acp",);

/** Reason recorded on static entries when the profile has no live connection. */
export const NO_LIVE_CONNECTION_REASON = "no live connection — reported from static profile config";

/** Free-tier truth exposed on each discovered model row. */
export interface FreeTierRowFields {
  /** Flavor that reported the row (same value as `harness`). */
  flavor: HarnessFlavor;
  /** `true` free, `false` known paid, `null` UNKNOWN. */
  free: boolean | null;
  /** ISO instant of the corroborating observation, else null. */
  observedAt: string | null;
  /** Vendor evidence URL for the free claim, else null. */
  evidenceUrl: string | null;
}

/** Capability facts merged onto a model id from the static capability table. */
export interface HarnessModelCapabilities {
  contextWindow: number | null;
  maxOutput: number | null;
  supportsTools: boolean;
  supportsVision: boolean;
  supportsThinking: boolean;
  modalities: string[];
}

/** One model id a live harness listing reported. */
export interface HarnessReportedModel extends FreeTierRowFields {
  source: "harness";
  /** Profile that reported the id. */
  profile: string;
  /** The profile's harness flavor (adapter family). */
  harness: HarnessFlavor;
  /** Core-facing `provider/id` id, as the adapter advertised it. */
  model: string;
  capabilities: HarnessModelCapabilities | null;
  /** Epoch ms from the live listing; absent on static fallbacks. */
  discoveredAt?: number;
}

/** One model id known only from static profile config (no live listing). */
export interface StaticFallbackModel extends FreeTierRowFields {
  source: "static";
  /** Profile the id is configured under. */
  profile: string;
  /** The profile's harness flavor (adapter family). */
  harness: HarnessFlavor;
  /** Configured `provider/id` tier model. */
  model: string;
  /** Why the harness listing was unavailable (no connection / listing failure). */
  reason: string;
  capabilities: HarnessModelCapabilities | null;
}

/** Discriminated union: harness-verified vs configured-only model ids. */
export type HarnessModelEntry = HarnessReportedModel | StaticFallbackModel;

/** One profile's discovery outcome. */
export interface ProfileModels {
  profile: string;
  harness: HarnessFlavor;
  models: HarnessModelEntry[];
}

/** Options for {@link discoverHarnessModels}. */
export interface DiscoverHarnessModelsOptions {
  /** The composed runtime (existing registry connections + config snapshot). */
  runtime: HarnessRuntime;
  /** Kysely handle for the static capability table. */
  db: Kysely<DB>;
  /** Optional harness-live observations that can corroborate free-tier truth. */
  observations?: FreeTierObservation[];
  /** Injected now for freshness; defaults to the wall clock at the boundary. */
  now?: string | number;
  /** Observation TTL; defaults to 15 minutes. */
  ttlMs?: number;
}

/**
 * Split a `provider/id` model id into the capability table's keys. The
 * prefix is the id's harness-side namespace: seeded rows use the flavor
 * namespaces (`codex`, `claude`), health-scan rows a registry instance
 * name. A prefix-less (or malformed) id keys on the profile's flavor.
 * @param options - the model id and the profile's flavor
 * @returns provider + model keys for the capability table.
 */
function capabilityKeys(options: { model: string; harness: HarnessFlavor },): {
  providerId: string;
  modelId: string;
} {
  const slash = options.model.indexOf("/",);
  if (slash <= 0 || slash === options.model.length - 1) {
    return { providerId: options.harness, modelId: options.model, };
  }

  return {
    providerId: options.model.slice(0, slash,),
    modelId: options.model.slice(slash + 1,),
  };
}

/**
 * Merge one id's enrichment from the static capability table. Fail-soft:
 * a lookup error omits capabilities instead of failing the discovery.
 * @param options - db handle, model id, and the profile's flavor
 * @returns capability facts, or null when the table does not know the model.
 */
async function enrichModel(
  options: { db: Kysely<DB>; model: string; harness: HarnessFlavor },
): Promise<HarnessModelCapabilities | null> {
  const { providerId, modelId, } = capabilityKeys({ model: options.model, harness: options.harness, },);
  try {
    const caps = await resolveModelCapabilities(options.db, providerId, modelId,);
    if (!caps) { return null; }

    return {
      contextWindow: caps.contextWindow,
      maxOutput: caps.maxOutput,
      supportsTools: caps.supportsTools,
      supportsVision: caps.supportsVision,
      supportsThinking: caps.supportsThinking,
      modalities: caps.modalities,
    };
  } catch (error) {
    log()?.warn("harness model enrichment failed — capabilities omitted", {
      model: options.model,
      error: asError(error,).message,
    },);

    return null;
  }
}

/** UNKNOWN free-tier fields — the resolver answer with no observation. */
function freeTierRow(options: { model: string; flavor: HarnessFlavor; profile: string },): FreeTierRowFields {
  const fact = resolveFreeTier(options,);
  return { flavor: fact.flavor, free: fact.free, observedAt: fact.observedAt, evidenceUrl: fact.evidenceUrl, };
}

/**
 * Static-config entries for one profile: its tier models in
 * `HARNESS_TIERS` order, deduplicated, capabilities left for enrichment.
 * An unknown profile (no config) yields no entries.
 * @param options - profile config (or undefined when unknown), its name,
 *   and the reason no live listing was available
 * @returns the static entries.
 */
export function staticHarnessModels(options: {
  profile: AcpProfileConfig | undefined;
  name: string;
  reason: string;
},): HarnessModelEntry[] {
  const cfg = options.profile;
  if (!cfg) { return []; }

  const harness: HarnessFlavor = cfg.harness ?? "omp";
  const seen = new Set<string>();
  const entries: HarnessModelEntry[] = [];
  for (const tier of HARNESS_TIERS) {
    const model = cfg.tiers[tier]?.model ?? "";
    if (model.length === 0 || seen.has(model,)) { continue; }

    seen.add(model,);
    entries.push({
      source: "static",
      profile: cfg.name,
      harness,
      model,
      reason: options.reason,
      capabilities: null,
      ...freeTierRow({ model, flavor: harness, profile: cfg.name, },),
    },);
  }

  return entries;
}

/**
 * Entries for the model ids a live harness listing reported: deduplicated,
 * empty ids dropped, capabilities left for enrichment.
 * @param options - the profile config, advertised ids and listing timestamp
 * @returns harness-reported entries.
 */
export function listedHarnessModels(options: {
  profile: AcpProfileConfig;
  models: string[];
  discoveredAt: number;
},): HarnessModelEntry[] {
  const harness: HarnessFlavor = options.profile.harness ?? "omp";
  const seen = new Set<string>();
  const entries: HarnessModelEntry[] = [];
  for (const model of options.models) {
    if (model.length === 0 || seen.has(model,)) { continue; }

    seen.add(model,);
    entries.push({
      source: "harness",
      profile: options.profile.name,
      harness,
      model,
      discoveredAt: options.discoveredAt,
      capabilities: null,
      ...freeTierRow({ model, flavor: harness, profile: options.profile.name, },),
    },);
  }

  return entries;
}

/**
 * Discover the models each configured profile offers, enriched from the
 * static capability table. Never spawns: live listings come only from
 * already-open connections; every other profile reports its static config.
 * Never throws for one profile's failure — that profile degrades to
 * static entries while the others are unaffected.
 * @param options - composed runtime + db handle
 * @returns one entry set per configured profile, in preference order.
 */
export async function discoverHarnessModels(options: DiscoverHarnessModelsOptions,): Promise<ProfileModels[]> {
  // Concurrent: each profile asks its OWN connection (separate process) and
  // its enrichment reads are independent; allSettled keeps preference order
  // and never lets one profile's harness failure sink the others. A
  // rejection here can only be a programming error (harness and enrichment
  // failures are caught inside discoverProfileModels) — surface it loudly.
  const settled = await Promise.allSettled(
    options.runtime.acp.profiles.map((profile,) =>
      discoverProfileModels({
        runtime: options.runtime,
        db: options.db,
        profile,
        observations: options.observations,
        now: options.now,
        ttlMs: options.ttlMs,
      },)
    ),
  );

  return settled.map((outcome,) => {
    if (outcome.status === "fulfilled") { return outcome.value; }

    throw outcome.reason;
  },);
}

/**
 * Discover one profile's models: ask the existing connection when there is
 * one (degrading to static config on a listing failure), else static config
 * directly — then enrich every distinct id from the capability table.
 * @param options - runtime, db handle, and the profile's config
 * @returns the profile's enriched entry set.
 */
async function discoverProfileModels(options: {
  runtime: HarnessRuntime;
  db: Kysely<DB>;
  profile: AcpProfileConfig;
  observations?: FreeTierObservation[];
  now?: string | number;
  ttlMs?: number;
},): Promise<ProfileModels> {
  const cfg = options.profile;
  const harness: HarnessFlavor = cfg.harness ?? "omp";
  const now = options.now ?? new Date().toISOString();
  const observations = options.observations ?? [];
  const adapter = options.runtime.registry.connection(cfg.name,);
  let entries: HarnessModelEntry[];
  if (!adapter) {
    entries = staticHarnessModels({ profile: cfg, name: cfg.name, reason: NO_LIVE_CONNECTION_REASON, },);
  } else {
    entries = await listedOrStaticEntries({ adapter, profile: cfg, },);
  }

  // Enrichment reads are independent I/O (capability-table lookups) — run
  // them concurrently over the distinct ids, then map results back by id.
  // enrichModel is total (it catches its own lookup failures), so every
  // outcome arrives fulfilled; a rejected outcome degrades to null like a
  // lookup miss instead of sinking the profile.
  const distinct = [...new Set(entries.map((entry,) => entry.model),),];
  const settled = await Promise.allSettled(
    distinct.map((model,) => enrichModel({ db: options.db, model, harness, },)),
  );

  const enrichments = new Map<string, HarnessModelCapabilities | null>(
    distinct.map((model, index,) => {
      const outcome = settled[index];
      return [model, outcome?.status === "fulfilled" ? outcome.value : null,];
    },),
  );

  return {
    profile: cfg.name,
    harness,
    models: entries.map((entry,) => {
      let observation = observations.find((candidate,) =>
        candidate.model === entry.model && candidate.flavor === harness && candidate.profile === cfg.name
      );

      // A successful live listing is itself a harness observation. The only
      // published cost fact available is the provider registry price: zero →
      // free, a price → paid, no price → UNKNOWN. Static rows get none.
      if (observation === undefined && entry.source === "harness") {
        const price = publishedCost(entry.model,);
        observation = {
          model: entry.model,
          flavor: harness,
          profile: cfg.name,
          source: "harness",
          free: price === undefined ? null : price === 0,
          observedAt: toDate(now,).toISOString(),
          evidenceUrl: null,
        };
      }

      const fact = resolveFreeTier({
        model: entry.model,
        flavor: harness,
        profile: cfg.name,
        observation,
        now,
        ttlMs: options.ttlMs,
      },);

      return {
        ...entry,
        flavor: fact.flavor,
        free: fact.free,
        observedAt: fact.observedAt,
        evidenceUrl: fact.evidenceUrl,
        capabilities: enrichments.get(entry.model,) ?? null,
      };
    },),
  };
}

/**
 * List one profile's models over its live connection, deduplicated, or —
 * when the listing rejects — fall back to that profile's static config
 * with the failure detail as the reason. The failure never propagates.
 * @param options - the live adapter, the profile's config
 * @returns harness-reported entries, or static fallback entries.
 */
async function listedOrStaticEntries(options: {
  adapter: HarnessAcpAdapter;
  profile: AcpProfileConfig;
},): Promise<HarnessModelEntry[]> {
  let ids: string[];
  try {
    ids = await options.adapter.enumerateModels();
  } catch (error) {
    const message = asError(error,).message;
    log()?.warn("harness model listing failed — profile degrades to static", {
      profile: options.profile.name,
      error: message,
    },);

    return staticHarnessModels({ profile: options.profile, name: options.profile.name, reason: message, },);
  }

  return listedHarnessModels({ profile: options.profile, models: ids, discoveredAt: Date.now(), },);
}

/**
 * USD per 1k tokens for a model id, from the provider registry. The id's
 * prefix is a HARNESS-side namespace the adapter advertises (the flavor's own
 * — `codex`, `claude`, `openrouter`, `custom` — or an upstream vendor prefix
 * like `zai`/`anthropic`), NOT a registered provider instance name: it is
 * matched against the registry's instance names, so only an instance
 * registered under exactly that name resolves — and only the omp/opencode
 * vendor prefixes can plausibly match one. Unknown when nothing matches, or
 * the provider publishes no price.
 * @param model - the `provider/id` model id
 * @returns the published price, or undefined when unknown.
 */
export function publishedCost(model: string,): number | undefined {
  const slash = model.indexOf("/",);
  if (slash <= 0 || slash === model.length - 1) { return undefined; }

  const provider = listProviders().find((entry,) => entry.name === model.slice(0, slash,));
  return provider?.capabilities.costPer1kTokens;
}

/**
 * Project discovered entries onto the shared router's candidate shape, so a
 * harness dispatch site can feed them to `ModelRouter.route` with an existing
 * `TaskSignal`. Input order is preserved (the router treats it as
 * preference). Each candidate also carries the price the provider instance
 * publishes (`ProviderCapabilities.costPer1kTokens`), looked up by matching
 * the model id's prefix against the registry's instance names — unknown when
 * no instance matches or publishes no price.
 * @param entries - discovered (already enriched) entries
 * @param options - optional clock and freshness bound for free-price admission
 * @returns `RoutableModel` candidates.
 */
export function toRoutableCandidates(
  entries: HarnessModelEntry[],
  options: { now?: number; freshnessMs?: number } = {},
): RoutableModel[] {
  const now = options.now ?? Date.now();
  return entries.map((entry,) => {
    const capabilities: Partial<Record<TaskCapability, boolean>> = {};
    const caps = entry.capabilities;
    if (caps) {
      capabilities.tools = caps.supportsTools;
      capabilities.thinking = caps.supportsThinking;
      if (caps.modalities.includes("text",)) { capabilities.text = true; }
      if (caps.modalities.includes("image",)) { capabilities.image = true; }
    }

    return {
      name: entry.profile,
      model: entry.model,
      capabilities,
      contextWindow: caps?.contextWindow ?? undefined,
      maxOutputTokens: caps?.maxOutput ?? undefined,
      costPer1kTokens: confirmedModelCost(entry, publishedCost(entry.model,), now, options.freshnessMs,),
    };
  },);
}

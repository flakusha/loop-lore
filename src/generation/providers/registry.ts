// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/generation/providers/registry.ts — Provider registry + resolveProvider
//
// Central registry for LLM provider instances. Providers register at startup.
// resolveProvider() handles resolution order: user BYO key → explicit provider/model → server default.
// See .plan/epics/epic-provider-plugin-ecosystem.md.
// size-allow: 400
import type { Kysely, } from "kysely";
import { getUnhealthyProviders, } from "../../admin/provider-health";
import type { Config, ModelLimits, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { getNonprogrammingTosAcks, } from "../../integrations/harness/admin-settings";
import { getChildLogger, } from "../../logger";
import { getRoutingCatalog, } from "../../models/grading-characteristics-catalog";
import { recordRoutingDecision, routingPolicySource, } from "../routing/decision-record";
import { orderByGenerationHistory, } from "../routing/generation-history";
import { assertPinnedAdmissible, buildCandidatePool, } from "../routing/pool";
import { deriveCostPer1kTokens, } from "../routing/provider-pricing";
import { cachedInputTokensFor, hasRoutingConstraints, routingReorders, sharedRouter, } from "../routing/router";
import type { TaskSignal, } from "../routing/task-signal";
import { INSTANCE_POOL, sharedTokenLedger, } from "../routing/token-ledger";
import { AnthropicProvider, } from "./anthropic";
import { circuitBreaker, } from "./circuit-breaker";
import { DeepLProvider, } from "./deepl";
import { GoogleTranslateProvider, } from "./google-translate";
import { LibreTranslateProvider, } from "./libretranslate";
import { OllamaNativeProvider, } from "./ollama-native";
import { OpenAiCompatibleProvider, } from "./openai-compatible";
import type { FailoverEntry, LLMProvider, UserApiKeyResolver, } from "./types";
import { userApiKeyResolver, } from "./user-api-key";

// ── Registry ──────────────────────────────────────────────

const registry = new Map<string, LLMProvider>();
const log = getChildLogger("generation.providers.registry",);
/**
 * @param name
 * @param provider
 * @returns {void}
 */
export function registerProvider(name: string, provider: LLMProvider,): void {
  if (registry.has(name,)) {
    return; // Idempotent — already registered (e.g. from test setup or previous init)
  }

  registry.set(name, provider,);
}

/**
 * @param name
 * @returns {LLMProvider | undefined}
 */
export function getProvider(name: string,): LLMProvider | undefined {
  return registry.get(name,);
}

/**
 * Remove a provider from the registry. Test suites must call this for any
 * provider they register: the registry is process-global, and a leftover
 * provider silently flips isLlmGenerationConfigured() to true in every
 * later test file sharing the process.
 * @param name
 * @returns {void}
 */
export function unregisterProvider(name: string,): void {
  registry.delete(name,);
}

/**
 * @returns {{ name: string; capabilities: ProviderCapabilities; }[]}
 */
export function listProviders(): { name: string; capabilities: LLMProvider["capabilities"] }[] {
  return Array.from(registry, ([name, provider,],) => ({
    name,
    capabilities: provider.capabilities,
  }),);
}

// ── Resolution ────────────────────────────────────────────

/** */
export interface ResolvedProvider {
  provider: LLMProvider;
  resolvedProviderName: string;
  resolvedModel: string;
  resolvedApiKey?: string;
  /**
   * Per-provider BYO key lookup. Always present (never a user key scoped to
   * one vendor), so a failover attempt against another provider resolves its
   * own key — usually undefined — instead of replaying `resolvedApiKey`.
   */
  resolveApiKey: UserApiKeyResolver;
  /** True when the caller pinned this provider (per-turn explicit or per-chat pin): strict-select, no rescue substitution. */
  pinned?: boolean;
  /**
   * BYO-seam user id, threaded for shared-ledger pool attribution
   * (BYO turns debit the user pool, never the instance pool).
   */
  userId?: string;
}

/**
 * Resolve provider + model for a generation request.
 *
 * Resolution order (per-turn explicit and per-chat pin are threaded by
 * callers as the explicit arguments; see `resolveGenerateTarget` /
 * `prepareGeneration`, autorouting Slice 5):
 * 1. User BYO API key (user_api_keys table)
 * 2. Explicit provider/model arguments (per-turn explicit > per-chat pin
 *    `chats.gm_config` provider/model keys, read by callers ahead of role pins)
 * 3. Admin role assignment / scenario ranking (callers resolve via
 *    `resolveModelRole` and pass the result in as the explicit arguments)
 * 4. Server default (config.generation.defaultProvider + defaultModels)
 *
 * Strict-select: with `pinned`, a coding-plan-restricted provider without
 * the admin non-programming ack throws
 * `tos_nonprogramming_unacknowledged:<name>` here, and callers must pass
 * `{ pinned: true }` to `buildFailoverList` so a provider failure fails
 * the turn instead of rescuing onto another provider.
 */
export interface ResolveProviderOpts {
  provider?: string;
  model?: string;
  userId?: string;
  config: Config;
  db?: Kysely<DB>;
  /** Strict-select pin: ToS-checked here; no failover rescue permitted. */
  pinned?: boolean;
}

/**
 * @param root0
 * @param root0.provider
 * @param root0.model
 * @param root0.userId
 * @param root0.config
 * @param root0.db
 * @throws {Error}
 * @returns {Promise<ResolvedProvider>}
 */
export async function resolveProvider({
  provider,
  model,
  userId,
  config,
  db,
  pinned,
}: ResolveProviderOpts,): Promise<ResolvedProvider> {
  let resolvedProviderName = provider ?? config.generation.defaultProvider;
  let resolvedModel = model ?? "";

  // 1. User BYO API key — scoped to the provider it was resolved for, and
  // re-resolvable per provider name for the rest of the failover chain.
  const resolveApiKey = userApiKeyResolver({ userId, config, db, },);
  const resolvedApiKey = await resolveApiKey(resolvedProviderName,);

  // 4. Fall back to server defaults
  if (!resolvedProviderName) {
    const instances = config.generation.providers.openaiCompatible;
    if (instances.length > 0) {
      resolvedProviderName = instances[0]!.name;
    }
  }

  if (!resolvedModel && resolvedProviderName) {
    resolvedModel = config.generation.defaultModels[resolvedProviderName] ?? "";
  }

  if (pinned && resolvedProviderName) {
    assertPinnedAdmissible(resolvedProviderName, config, getNonprogrammingTosAcks(),);
  }

  const resolvedProvider = resolvedProviderName ? getProvider(resolvedProviderName,) : undefined;
  if (!resolvedProvider) {
    throw new Error(
      `No provider resolved for "${resolvedProviderName}". Configure a provider in config file or LLM_PROVIDER_* env vars.`,
    );
  }

  return {
    provider: resolvedProvider,
    resolvedProviderName,
    resolvedModel,
    resolvedApiKey,
    resolveApiKey,
    pinned,
    userId,
  };
}

/** Structural slice of a provider-instance config this module reads. */
interface InstanceModelSource {
  name: string;
  model?: string;
  models?: Record<string, ModelLimits>;
}

/**
 * Push one instance-default entry (model-less: dispatches the request
 * model) plus one per-model entry per non-default `models` key. The
 * instance default is skipped twice over: its own declared `model`
 * and the generation-level `defaultModels[name]` the default entry
 * dispatches in the common resolution path.
 */
function pushInstanceEntries(
  result: FailoverEntry[],
  name: string,
  provider: LLMProvider,
  instance: InstanceModelSource | undefined,
  defaultModel: string | undefined,
): void {
  result.push({ name, provider, },);
  if (instance?.models === undefined) { return; }
  for (const model of Object.keys(instance.models,)) {
    if (model === instance.model || model === defaultModel) { continue; }
    result.push({ name, provider, model, },);
  }
}

/**
 * Build an ordered failover list of providers for callWithFailover().
 *
 * Returns the primary provider first, then any additional providers
 * from config that differ from the primary. Does NOT include all
 * registered providers — only those explicitly configured.
 *
 * With a `signal` AND a routing policy that can reorder, the router owns the
 * whole order — primary included. Otherwise the list is exactly the
 * pre-routing config order.
 *
 * Strict-select (`opts.pinned`): single-candidate list, no rescue
 * substitution on provider failure, and the ToS pin check runs here too.
 * Unpinned with a signal: the ToS pool filter (`buildCandidatePool`) drops
 * coding-plan-restricted members without the admin ack BEFORE ranking, so
 * fallback chains are truncated at the ToS boundary.
 * @param primaryName
 * @param config
 * @param signal
 * @param opts - `{ pinned: true }` for strict-select single-candidate lists
 * Per-model expansion (unpinned only): each instance also contributes
 * one entry per NON-default key of its configured `models` map
 * (`{model}` set, dispatched with that model by callWithFailover);
 * the instance-default entry remains model-less and dispatches the
 * request model. `models` maps carry context/output limits plus
 * optional admin-filled $/1M pricing — candidates without pricing get
 * unknown cost (never fabricated), so they sort last among equals but
 * are never excluded.
 * @returns {FailoverEntry[]}
 */
export function buildFailoverList(
  primaryName: string,
  config?: Config,
  signal?: TaskSignal,
  opts?: { pinned?: boolean },
): FailoverEntry[] {
  const primary = getProvider(primaryName,);
  if (!primary) { return []; }

  // Strict-select pin: exactly the pinned provider or a named failure.
  if (opts?.pinned) {
    assertPinnedAdmissible(primaryName, config, getNonprogrammingTosAcks(),);
    return [{ name: primaryName, provider: primary, },];
  }

  const providers = config?.generation?.providers;
  const defaultModelFor = (name: string,): string | undefined => config?.generation?.defaultModels?.[name];
  const findInstance = (name: string,): InstanceModelSource | undefined =>
    (providers?.openaiCompatible ?? []).find((i,) => i.name === name) ??
      (providers?.anthropic?.name === name ? providers.anthropic : undefined) ??
      (providers?.ollamaNative?.name === name ? providers.ollamaNative : undefined);

  // Primary first (with its per-model entries), then other configured
  // providers as fallbacks. Only providers actually registered in the
  // registry are included.
  //
  // The whole path is optional-chained: callers legitimately pass a partial
  // Config (tests build a stub, `callAux` forwards whatever it was handed).
  // A missing `generation.providers` must degrade to the primary-only list,
  // never throw — a throw here aborts the dispatch it was meant to describe.
  let result: FailoverEntry[] = [];
  pushInstanceEntries(result, primaryName, primary, findInstance(primaryName,), defaultModelFor(primaryName,),);
  for (const instance of providers?.openaiCompatible ?? []) {
    if (instance.name !== primaryName && registry.has(instance.name,)) {
      pushInstanceEntries(
        result,
        instance.name,
        registry.get(instance.name,)!,
        instance,
        defaultModelFor(instance.name,),
      );
    }
  }

  const anthropic = providers?.anthropic;
  if (anthropic && anthropic.name !== primaryName && registry.has(anthropic.name,)) {
    pushInstanceEntries(
      result,
      anthropic.name,
      registry.get(anthropic.name,)!,
      anthropic,
      defaultModelFor(anthropic.name,),
    );
  }

  const ollama = providers?.ollamaNative;
  if (ollama && ollama.name !== primaryName && registry.has(ollama.name,)) {
    pushInstanceEntries(result, ollama.name, registry.get(ollama.name,)!, ollama, defaultModelFor(ollama.name,),);
  }

  // Translation-only providers (deepl/libretranslate/googleTranslate) are
  // deliberately EXCLUDED: callWithFailover calls prov.complete() with no
  // modality gate, so a chat-generation failover into a translation API
  // would return a bare translation as a chat turn. They remain registered
  // and reachable through the translation path (model-roles "translator").

  // Effective model per entry: per-model entries dispatch their own
  // model; the instance-default entry dispatches the resolved request
  // model, approximated here by the generation default for ranking /
  // ledger-keying purposes (its ledger debit keys the request model
  // at dispatch).
  const entryModel = (entry: FailoverEntry,): string => entry.model ?? defaultModelFor(entry.name,) ?? "";
  const entryId = (entry: FailoverEntry,): string =>
    entry.model === undefined ? entry.name : `${entry.name}|${entry.model}`;

  // Pool filters before ranking (non-programming surfaces only; no-op
  // for harness/background): ToS (throws the named empty-pool error),
  // then shared-ledger exhaustion at each instance tokensPerDay cap
  // (Slice 8 + D4; absent cap = quota-only), then D5 prognosis for
  // interactive turns. Pinned lists returned above, so strict pins —
  // incl. BYO — are unaffected; BYO turns debit the user pool and never
  // exhaust the instance pool.
  if (signal) {
    const pool = buildCandidatePool(signal, result, config, getNonprogrammingTosAcks(), {
      ledger: sharedTokenLedger,
      scope: INSTANCE_POOL,
      modelFor: entryModel,
    },);

    result = pool.admitted;
    if (pool.excluded.length > 0) {
      log?.debug("failover pool ToS-filtered", { taskType: signal.taskType, excluded: pool.excluded, },);
    }
  }

  const routing = config?.generation?.routing;
  let ordered = result;
  const constraintsActive = hasRoutingConstraints(routing, signal,);
  const policyActive = routingReorders(routing,) || constraintsActive;
  if (signal || constraintsActive) {
    const candidates = result.map((entry,) => {
      const model = entryModel(entry,);
      // Per-model pricing (admin-filled pricingPer1M on the models
      // map) derives this entry's cost scalar; without pricing the
      // entry stays unknown (undefined — sorted last, never excluded),
      // exactly as before. Per-model latency stays unknown: no
      // per-model latency source exists. The instance-default entry
      // keeps its instance-declared scalar, falling back to pricing
      // derived from the default model's map entry / capabilities.
      const instance = findInstance(entry.name,);
      const limits = entry.model === undefined ? undefined : instance?.models?.[entry.model];
      const defaultLimits = entry.model === undefined && instance?.model !== undefined
        ? instance.models?.[instance.model]
        : undefined;

      const pricing = entry.model === undefined
        ? (defaultLimits?.pricingPer1M ?? entry.provider.capabilities.pricingPer1M)
        : limits?.pricingPer1M;

      const derivedCost = deriveCostPer1kTokens(pricing,);
      return {
        // Composite identity travels on entryId (provider|model for
        // per-model entries, plain provider name for the default
        // entry): the router's catalog tie-break identity is
        // (name, model), so `name` stays the provider instance name
        // and same-instance entries map back via entryId below —
        // they must not collapse into one another.
        name: entry.name,
        entryId: entryId(entry,),
        provider: entry.name,
        model,
        capabilities: entry.provider.capabilities,
        // The router's scoring fields (cost/latency/window) already live on
        // `capabilities`; restating them per field is a copy that can drift.
        ...entry.provider.capabilities,
        ...(limits === undefined ? {} : { contextWindow: limits.contextLimit, maxOutputTokens: limits.maxOutput, }),
        ...(entry.model === undefined
          ? (pricing === undefined
            ? {}
            : {
              costPer1kTokens: entry.provider.capabilities.costPer1kTokens ?? derivedCost,
              pricingPer1M: pricing,
            })
          : {
            costPer1kTokens: deriveCostPer1kTokens(limits?.pricingPer1M,),
            avgLatencyMs: undefined,
            pricingPer1M: limits?.pricingPer1M,
          }),
        cachedInputTokens: cachedInputTokensFor(entry.name, model,),
      };
    },);

    // Consult when policy reorders, a real cache hint can break a tie, or
    // the signal carries an urgency default (interactive=fastest,
    // auto-gen=cheapest; router applies it only absent rule/strategy).
    const hasCacheHint = candidates.some(
      (c,) =>
        typeof c.cachedInputTokens === "number" && Number.isFinite(c.cachedInputTokens,) && c.cachedInputTokens > 0,
    );

    const urgencyReorders = signal?.taskType === "interactive-turn" || signal?.taskType === "auto-gen";

    if (policyActive || hasCacheHint || urgencyReorders) {
      const routed = sharedRouter(routing,).route(signal ?? null, candidates, { catalog: getRoutingCatalog(), },);
      // The router owns the whole order, primary included: emitting the caller's
      // primary first AND the router's chain would dispatch one provider twice and
      // never attempt the one the router actually chose. A null primary means
      // every candidate was ineligible — keep the config order rather than
      // dispatch nothing, unless hard constraints excluded every candidate, in
      // which case the refusal is fail-closed (empty list).
      if (routed.reason === "routing_constraints_excluded_all") {
        ordered = [];
      } else if (routed.primary !== null) {
        const byId = new Map(candidates.map((c, i,) => [c.entryId, result[i]!,] as const),);
        ordered = [routed.primary, ...routed.fallbacks,].map((m,) => byId.get(m.entryId,)).filter((e,) =>
          e !== undefined
        );
      }

      log?.debug("failover list routed", {
        taskType: signal?.taskType,
        consultedBecause: routingReorders(routing,)
          ? "policy"
          : constraintsActive
          ? "constraints"
          : "cache_hint",
        candidateCount: candidates.length,
        primary: routed.primary?.name ?? null,
        reason: routed.reason,
        order: ordered.map((e,) => e.name),
      },);

      recordRoutingDecision({
        source: "generation-failover",
        taskType: signal?.taskType,
        strategy: routing?.strategy ?? "config-order",
        policySource: policyActive
          ? routingPolicySource(routing, signal,)
          : "cache-hint",
        candidates: candidates.map((candidate, order,) => ({
          id: candidate.entryId,
          model: candidate.model,
          provider: candidate.provider,
          order,
        })),
        skips: routed.skips ?? [],
        winner: ordered[0]?.name,
        outcome: ordered.length > 0 ? "selected" : "empty",
        at: new Date().toISOString(),
      },);
    } else {
      recordRoutingDecision({
        source: "generation-failover",
        taskType: signal?.taskType,
        strategy: routing?.strategy ?? "config-order",
        policySource: "not-consulted",
        candidates: candidates.map((candidate, order,) => ({
          id: candidate.entryId,
          model: candidate.model,
          provider: candidate.provider,
          order,
        })),
        skips: [],
        winner: ordered[0]?.name,
        outcome: "not-consulted",
        at: new Date().toISOString(),
      },);
    }
  }

  // Performed-history prior (Slice 6): stable-partition failure-dominated
  // entries behind the rest. Runs AFTER every hard filter (ToS pool and
  // shared-ledger exhaustion above; router capability eligibility inside
  // route()) and after router ordering, so it outranks cost/scenario/
  // advisory tie-breaks while preserving router order within each
  // partition; it never re-admits an excluded entry and never excludes.
  // Pinned lists returned above, so strict pins are unaffected.
  ordered = orderByGenerationHistory(ordered, (entry,) => ({ provider: entry.name, model: entry.model, }),);

  // No scan yet → empty cache → unchanged chain. All-unhealthy → [] so dispatch
  // fails closed instead of falling back onto a provider we know is bad.
  const unhealthy = new Set(getUnhealthyProviders(),);
  return unhealthy.size === 0 ? ordered : ordered.filter((entry,) => !unhealthy.has(entry.name,));
}

/**
 * Naming-only fallback map for provider-health diagnostics, derived from
 * the configured provider order (the same pre-routing order
 * buildFailoverList walks): each configured provider maps to the next
 * configured one. Providers that are registered but not configured (or
 * configured with no successor) get no entry — classifyProviderDiagnostic
 * then suggests nothing, so the scan verdict is unchanged. No dispatch
 * reads this map; it only names a successor in diagnostics.
 * @param config - server config (partial configs degrade to an empty map)
 * @returns fallback provider name per provider name
 */
export function buildProviderFallbackMap(
  config?: Config,
): Record<string, string> {
  const providers = config?.generation?.providers;
  const ordered: string[] = [];
  const push = (name: string | undefined,): void => {
    if (name && registry.has(name,) && !ordered.includes(name,)) { ordered.push(name,); }
  };

  for (const instance of providers?.openaiCompatible ?? []) { push(instance.name,); }
  push(providers?.anthropic?.name,);
  push(providers?.ollamaNative?.name,);
  const fallbacks: Record<string, string> = {};
  for (let i = 0; i + 1 < ordered.length; i++) { fallbacks[ordered[i]!] = ordered[i + 1]!; }
  return fallbacks;
}

/**
 * Initialize providers from config on startup
 * @param config
 * @returns {void}
 */
export function initializeProviders(config: Config,): void {
  for (const instance of config.generation.providers.openaiCompatible) {
    if (getProvider(instance.name,)) {
      continue;
    }

    const provider = new OpenAiCompatibleProvider(instance,);
    registerProvider(instance.name, provider,);
    circuitBreaker.register(instance.name,);
  }

  if (config.generation.providers.anthropic && !getProvider(config.generation.providers.anthropic.name,)) {
    const provider = new AnthropicProvider(config.generation.providers.anthropic,);
    registerProvider(config.generation.providers.anthropic.name, provider,);
    circuitBreaker.register(config.generation.providers.anthropic.name,);
  }

  if (
    config.generation.providers.ollamaNative &&
    !getProvider(config.generation.providers.ollamaNative.name,)
  ) {
    const provider = new OllamaNativeProvider(config.generation.providers.ollamaNative,);
    registerProvider(config.generation.providers.ollamaNative.name, provider,);
    circuitBreaker.register(config.generation.providers.ollamaNative.name,);
  }

  if (config.generation.providers.deepl && !getProvider(config.generation.providers.deepl.name,)) {
    const provider = new DeepLProvider(config.generation.providers.deepl,);
    registerProvider(config.generation.providers.deepl.name, provider,);
    circuitBreaker.register(config.generation.providers.deepl.name,);
  }

  if (
    config.generation.providers.libretranslate &&
    !getProvider(config.generation.providers.libretranslate.name,)
  ) {
    const provider = new LibreTranslateProvider(config.generation.providers.libretranslate,);
    registerProvider(config.generation.providers.libretranslate.name, provider,);
    circuitBreaker.register(config.generation.providers.libretranslate.name,);
  }

  if (
    config.generation.providers.googleTranslate &&
    !getProvider(config.generation.providers.googleTranslate.name,)
  ) {
    const provider = new GoogleTranslateProvider(config.generation.providers.googleTranslate,);
    registerProvider(config.generation.providers.googleTranslate.name, provider,);
    circuitBreaker.register(config.generation.providers.googleTranslate.name,);
  }
}

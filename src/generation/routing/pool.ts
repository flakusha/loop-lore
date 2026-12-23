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
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import {
  type AckedUsesFor,
  ackedUsesFromMap,
  LEGACY_NONPROGRAMMING_USES,
  NONPROGRAMMING_TOS_UNACKNOWLEDGED,
  TOS_USE_DENIED,
} from "../../integrations/harness/profile-admission";
import {
  entitlementForAuthMode,
  providerTosApplicability,
  providerTosInfo,
  providerTosRestriction,
  type TosRestriction,
  type UseApplicability,
} from "../../integrations/harness/provider-tos";
import { jsonParseOr, } from "../../utils";
import { deriveCostPer1kTokens, type PricingPer1M, sanitizePricingPer1M, } from "./provider-pricing";
import { type TaskSignal, type TaskType, type TosUseClass, usesForSignal, usesForTaskType, } from "./task-signal";
import { INSTANCE_POOL, sharedTokenLedger, type TokenLedger, type TokenPoolScope, } from "./token-ledger";
import { type ProviderUsageSnapshot, sharedUsageDiscovery, } from "./usage-discovery";

/** Surface class for the ToS pool rule. */
export type SurfaceClass = "programming" | "non-programming";

/**
 * Map a task type to its surface class: `non-programming` iff any default
 * ToS use is not `coding`. This preserves the historical split (chat,
 * auto-gen and AUX gated; harness, embeddings and rerank no-op) while the
 * use taxonomy becomes the single source.
 * @param taskType - caller-declared task class
 * @returns the surface class
 */
export function surfaceClass(taskType: TaskType,): SurfaceClass {
  return usesForTaskType(taskType,).every((use,) => use === "coding") ? "programming" : "non-programming";
}

/** True when the task type serves a non-programming surface. */
export function isNonProgrammingSurface(taskType: TaskType,): boolean {
  return surfaceClass(taskType,) === "non-programming";
}

function findInstanceConfig(name: string, cfg?: Config,) {
  const providers = cfg?.generation?.providers;
  return providers?.openaiCompatible?.find((i,) => i.name === name) ??
    (providers?.anthropic?.name === name ? providers.anthropic : undefined) ??
    (providers?.ollamaNative?.name === name ? providers.ollamaNative : undefined);
}

/**
 * Instance `tokensPerDay` cap for one registry name, or undefined when
 * the instance is unconfigured or sets no cap (no cap = quota-only).
 * @param name - registry provider/instance name
 * @param cfg - server config, when available
 * @returns the rolling 24h token cap, when configured
 */
export function instanceTokensPerDay(name: string, cfg?: Config,): number | undefined {
  return findInstanceConfig(name, cfg,)?.tokensPerDay;
}

function isLocalUrl(baseUrl: string | undefined,): boolean {
  if (!baseUrl) { return false; }
  try {
    const host = new URL(baseUrl,).hostname.toLowerCase();
    return host === "localhost" || host === "::1" || host === "0.0.0.0" ||
      host.startsWith("127.",) || host.endsWith(".local",) || !host.includes(".",);
  } catch {
    return false;
  }
}

/**
 * Proven entitlement restriction for one registry provider name, or
 * `undefined` when the name is not a known harness flavor and no instance
 * config proves an auth mode (admitted — see module doc).
 * @param name - registry provider/instance name
 * @param cfg - server config, when available
 * @returns the restriction, or undefined for unclassifiable endpoint names
 */
export function instanceRestriction(name: string, cfg?: Config,): TosRestriction | undefined {
  if (cfg?.generation?.providers?.ollamaNative?.name === name) { return "local"; }
  const instance = findInstanceConfig(name, cfg,);

  if (instance) {
    if (isLocalUrl(instance.baseUrl,)) { return "local"; }
    // Subscription-auth instance (authMode marker, or a subscription
    // credential env ref): coding-plan-restricted fail-closed, same proof
    // point as harness profiles. BYO subscription turns still dispatch when
    // pinned/acknowledged and debit the per-user pool via poolScopeFor.
    const mode = instance.authMode ?? (instance.subscriptionCredentialEnv ? "subscription" : undefined);
    if (mode === "subscription" || mode === "subscription-signin") { return "coding-plan-restricted"; }
    return "unrestricted-api";
  }

  const profile = cfg?.harness?.acp?.profiles?.find((p,) => p.name === name);
  if (profile) { return providerTosRestriction(profile.harness, profile.authMode,); }
  try {
    // Known harness flavor: its matrix default. Unknown endpoint names stay
    // unclassifiable (admitted), as before the matrix refactor.
    providerTosInfo(name,);
    return providerTosRestriction(name,);
  } catch {
    return undefined;
  }
}

/**
 * Entitlement and per-use applicability for one registry provider/instance/
 * profile name: the same resolution the pool gate uses, exposed for the
 * picker endpoint. Never returns baseUrl, command or credential material.
 * @param name - registry provider/instance/profile name
 * @param cfg - server config, when available
 * @returns the resolved applicability row (fail-closed for unknown flavors)
 */
export function instanceTosApplicability(
  name: string,
  cfg?: Config,
): Pick<ReturnType<typeof providerTosApplicability>, "entitlement" | "matrixVersion" | "uses"> {
  const profile = cfg?.harness?.acp?.profiles?.find((p,) => p.name === name);
  const instance = findInstanceConfig(name, cfg,);
  const authMode = profile?.authMode ?? instance?.authMode ??
    (instance?.subscriptionCredentialEnv ? "subscription" : undefined);

  const local = (instance !== undefined && isLocalUrl(instance.baseUrl,)) ||
    cfg?.generation?.providers?.ollamaNative?.name === name ||
    authMode === "local";

  const row = providerTosApplicability(profile?.harness ?? name, local ? "local" : entitlementForAuthMode(authMode,),);
  return { entitlement: row.entitlement, matrixVersion: row.matrixVersion, uses: row.uses, };
}

/**
 * Per-use applicability for a candidate the legacy restriction gates, or
 * null when it is not gated at all (api/local entitlement).
 * @param name - registry provider/instance/profile name
 * @param cfg - server config, when available
 * @returns the use table, or null when the candidate is not ToS-gated
 */
function gatedUseApplicability(
  name: string,
  cfg: Config | undefined,
): Record<TosUseClass, UseApplicability> | null {
  if (instanceRestriction(name, cfg,) !== "coding-plan-restricted") { return null; }
  return instanceTosApplicability(name, cfg,).uses;
}

/**
 * The named ToS denial for one candidate against the required uses, or null
 * when admitted. A `denied` use is never admitted, ack or not; an `unknown`
 * use needs an ack for that exact use.
 * @param name - candidate name
 * @param cfg - server config, when available
 * @param uses - required use classes
 * @param ackedUses - uses acknowledged in force for this candidate
 * @returns `tos_use_denied:<name>:<use>` / `tos_nonprogramming_unacknowledged:<name>:<use>`, or null
 */
function useDenialCode(
  name: string,
  cfg: Config | undefined,
  uses: readonly TosUseClass[],
  ackedUses: ReadonlySet<TosUseClass>,
): string | null {
  const applicability = gatedUseApplicability(name, cfg,);
  if (!applicability) { return null; }
  for (const use of uses) {
    const verdict = applicability[use].verdict;
    if (verdict === "denied") { return `${TOS_USE_DENIED}:${name}:${use}`; }
    if (verdict === "unknown" && !ackedUses.has(use,)) {
      return `${NONPROGRAMMING_TOS_UNACKNOWLEDGED}:${name}:${use}`;
    }
  }

  return null;
}

/** Whether this member is excluded from a non-programming pool under the legacy binary ack. */
export function isExcludedFromNonProgramming(
  name: string,
  cfg: Config | undefined,
  acks: Readonly<Record<string, boolean>>,
): boolean {
  return useDenialCode(name, cfg, LEGACY_NONPROGRAMMING_USES, ackedUsesFromMap(acks, name,),) !== null;
}

/**
 * Throw the named hard-block error when a PINNED provider is not admissible
 * for the required uses: an explicitly denied use is never admitted, and an
 * unknown use needs an ack for that exact use. Pinned is never substituted.
 * @param name - pinned provider/profile name
 * @param cfg - server config, when available
 * @param acks - legacy admin non-programming ack map (profile/instance name → bool)
 * @param uses - required use classes; defaults to the legacy non-programming set
 * @param ackedUsesFor - per-use ack resolver; defaults to the legacy binary ack mapping
 * @throws {Error} named hard-block error when the pinned provider is denied
 */
export function assertPinnedAdmissible(
  name: string,
  cfg: Config | undefined,
  acks: Readonly<Record<string, boolean>>,
  uses: readonly TosUseClass[] = LEGACY_NONPROGRAMMING_USES,
  ackedUsesFor: AckedUsesFor = (acked,) => ackedUsesFromMap(acks, acked,),
): void {
  const code = useDenialCode(name, cfg, uses, ackedUsesFor(name,),);
  if (!code) { return; }
  const use = code.slice(code.lastIndexOf(":",) + 1,);
  const detail = code.startsWith(`${TOS_USE_DENIED}:`,)
    ? `is explicitly denied the "${use}" use by provider terms; no acknowledgement can admit it`
    : `requires an admin acknowledgement for the "${use}" use and none is in force`;

  throw new Error(
    `${code}: pinned provider "${name}" ${detail}; disabled by instance policy — ` +
      `ask an admin or switch to Auto`,
  );
}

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

/** A per-chat provider/model pin read from `chats.gm_config`. */
export interface ChatPin {
  provider?: string;
  model?: string;
}

/**
 * Parse a per-chat pin from a `chats.gm_config` blob (JSON string or
 * object). There is no `chats.settings` column; `gm_config` is the
 * per-chat JSON blob (assistantTuning already lives there).
 * Only `provider`/`model` (alias `modelId`) string keys count; anything else
 * is not a pin.
 * @param settings - raw `chats.gm_config` value
 * @returns the pin, possibly empty
 */
export function parseChatPin(settings: unknown,): ChatPin {
  let value: unknown = settings;
  if (typeof settings === "string") {
    value = jsonParseOr<unknown>(settings, undefined,);
  }

  if (!value || typeof value !== "object") { return {}; }
  const record = value as Record<string, unknown>;
  const provider = typeof record.provider === "string" && record.provider ? record.provider : undefined;
  const modelRaw = record.model ?? record.modelId;
  const model = typeof modelRaw === "string" && modelRaw ? modelRaw : undefined;
  return { provider, model, };
}

/**
 * Read the per-chat pin for one chat, or an empty pin when unset.
 * @param db - database handle
 * @param chatId - chat id
 * @returns the pin, possibly empty
 */
export async function readChatPin(db: Kysely<DB>, chatId: string,): Promise<ChatPin> {
  const row = await db.selectFrom("chats",).select(["gm_config",],).where("id", "=", chatId,).executeTakeFirst();
  return parseChatPin(row?.gm_config,);
}

/**
 * Read the per-actor pin for one actor (`actors.settings` provider/model
 * keys, same shape as the chat pin), or an empty pin when unset. Used by
 * the group cascade so each participant routes by its own pin (Slice 10).
 * @param db - database handle
 * @param actorId - actor id
 * @returns the pin, possibly empty
 */
export async function readActorPin(db: Kysely<DB>, actorId: string,): Promise<ChatPin> {
  const row = await db.selectFrom("actors",).select(["settings",],).where("id", "=", actorId,).executeTakeFirst();
  return parseChatPin(row?.settings,);
}

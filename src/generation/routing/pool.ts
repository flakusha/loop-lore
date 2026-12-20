// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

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
 * `anthropic` instance is an API endpoint by construction (apiKey / apiKeyEnv
 * / per-user BYO key are all api-key auth; there is no subscription-sign-in
 * field in `ProviderInstanceConfig`), so it classifies `unrestricted-api`
 * unless its baseUrl is local (`local`). A name with no configured instance
 * falls back to the harness-flavor default via `providerTosInfo` — known
 * subscription-capable flavors (codex, claude-code, cursor, …) fail closed
 * to restricted; unknown names are admitted (registry membership implies an
 * endpoint provider; a subscription sign-in cannot be expressed in config).
 */
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { NONPROGRAMMING_TOS_UNACKNOWLEDGED, } from "../../integrations/harness/profile-admission";
import { providerTosInfo, providerTosRestriction, type TosRestriction, } from "../../integrations/harness/provider-tos";
import { jsonParseOr, } from "../../utils";
import type { TaskSignal, TaskType, } from "./task-signal";

/** Surface class for the ToS pool rule. */
export type SurfaceClass = "programming" | "non-programming";

/**
 * Map a task type to its surface class. `background` (embeddings) and
 * `reranking` are provider-API mechanics, not chat surfaces, so they stay
 * on the programming side of the filter (no-op).
 * @param taskType - caller-declared task class
 * @returns the surface class
 */
export function surfaceClass(taskType: TaskType,): SurfaceClass {
  return taskType === "interactive-turn" || taskType === "auto-gen" ||
      (taskType !== "harness" && taskType !== "background" && taskType !== "reranking")
    ? "non-programming"
    : "programming";
}

/** True when the task type serves a non-programming surface. */
export function isNonProgrammingSurface(taskType: TaskType,): boolean {
  return surfaceClass(taskType,) === "non-programming";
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
  const providers = cfg?.generation?.providers;
  if (providers?.ollamaNative?.name === name) { return "local"; }
  const instance = providers?.openaiCompatible?.find((i,) => i.name === name) ??
    (providers?.anthropic?.name === name ? providers.anthropic : undefined);

  if (instance) {
    return isLocalUrl(instance.baseUrl,) ? "local" : "unrestricted-api";
  }

  const profile = cfg?.harness?.acp?.profiles?.find((p,) => p.name === name);
  if (profile) { return providerTosRestriction(profile.harness, profile.authMode,); }
  try {
    return providerTosInfo(name,).restriction;
  } catch {
    return undefined;
  }
}

/** Whether this member is excluded from a non-programming pool. */
export function isExcludedFromNonProgramming(
  name: string,
  cfg: Config | undefined,
  acks: Readonly<Record<string, boolean>>,
): boolean {
  return instanceRestriction(name, cfg,) === "coding-plan-restricted" && acks[name] !== true;
}

/**
 * Throw the named hard-block error when a PINNED provider is
 * coding-plan-restricted without the admin non-programming ack in force.
 * @param name - pinned provider/profile name
 * @param cfg - server config, when available
 * @param acks - admin non-programming ack map (profile/instance name → bool)
 * @throws {Error} named hard-block error when the pinned provider is
 * coding-plan-restricted without the admin non-programming ack
 */
export function assertPinnedAdmissible(
  name: string,
  cfg: Config | undefined,
  acks: Readonly<Record<string, boolean>>,
): void {
  if (isExcludedFromNonProgramming(name, cfg, acks,)) {
    throw new Error(
      `${NONPROGRAMMING_TOS_UNACKNOWLEDGED}:${name}: pinned provider "${name}" is ` +
        `coding-plan-restricted for non-programming surfaces and has no admin ` +
        `non-programming acknowledgement in force; disabled by instance policy — ` +
        `ask an admin or switch to Auto`,
    );
  }
}

/** Result of {@link buildCandidatePool}. */
export interface CandidatePool<T,> {
  admitted: T[];
  /** ToS denial codes (`tos_nonprogramming_unacknowledged:<name>`) for dropped members. */
  excluded: string[];
}

/**
 * Build the candidate pool for one signal: ToS-filter BEFORE ranking, never
 * score-then-filter. Throws a named error when a non-empty candidate set is
 * emptied by the filter. Slice 7 (aux) entry point — same signature.
 * @param signal - caller-declared task signal
 * @param candidates - pool members (each carries its registry `name`)
 * @param cfg - server config for auth-mode proof, when available
 * @param acks - admin non-programming ack map; absent = no acks in force
 * @returns admitted members plus exclusion codes
 * @throws {Error} named empty-pool error when the ToS filter excludes
 * every candidate from a non-empty candidate set
 */
export function buildCandidatePool<T extends { name: string },>(
  signal: TaskSignal,
  candidates: readonly T[],
  cfg?: Config,
  acks: Readonly<Record<string, boolean>> = {},
): CandidatePool<T> {
  if (!isNonProgrammingSurface(signal.taskType,) || candidates.length === 0) {
    return { admitted: [...candidates,], excluded: [], };
  }

  const admitted: T[] = [];
  const excluded: string[] = [];
  for (const candidate of candidates) {
    if (isExcludedFromNonProgramming(candidate.name, cfg, acks,)) {
      excluded.push(`${NONPROGRAMMING_TOS_UNACKNOWLEDGED}:${candidate.name}`,);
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

  return { admitted, excluded, };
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

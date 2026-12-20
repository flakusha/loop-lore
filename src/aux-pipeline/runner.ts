// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 270

/**
 * AUX Pipeline — Runner
 *
 * Single shared policy for all auxiliary LLM calls:
 * - Fast resolution: auxiliary model role, small max tokens
 * - Hard timeout: never block the chat path
 * - Deterministic: 0.0 temperature
 * - BYO parity: apiKey resolved via resolveProvider (user → chat/actor → server)
 * - Telemetry: one event per call with latency + token usage
 * - ToS pool (Slice 7): candidates pass `buildCandidatePool` before dispatch;
 *   restricted-unacknowledged candidates are skipped to the next candidate,
 *   and null is returned only when none remain or all fail.
 *
 * Graceful degradation: any failure returns null — callers fall back.
 */
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { type ResolvedModelRole, resolveModelRole, } from "../admin/model-roles";
import type { Config, } from "../config/schema";
import { ModelRole, } from "../db/enums-core";
import type { DB, } from "../db/schema";
import type { GenerationMessage, } from "../generation/gen-types-options";
import { callWithFailover, } from "../generation/providers/call-with-failover";
import { getProvider, resolveProvider, } from "../generation/providers/registry";
import { ByoKeyDecryptError, } from "../generation/providers/user-api-key";
import { assertPinnedAdmissible, buildCandidatePool, } from "../generation/routing/pool";
import { toTaskSignal, } from "../generation/routing/task-signal";
import { getSchedulerManager, } from "../generation/scheduler";
import { getNonprogrammingTosAcks, } from "../integrations/harness/admin-settings";
import { PriorityLevel, } from "../llm";
import { getLogger, } from "../logger";
import { isTelemetryEnabled, record, } from "../telemetry/service";
import { asError, safeJsonParse, } from "../utils";
import { tryDecisionTransport, } from "./decision-registry";
import { AUX_CLASSIFICATION_TASKS, } from "./template-registry";
import type { AuxCallOptions, AuxCallResult, AuxTaskName, } from "./types";

const DEFAULT_TIMEOUT_MS = 2000;
const DEFAULT_TEMPERATURE = 0;
const DEFAULT_MAX_TOKENS = 100;
const AUX_TELEMETRY_EVENT = "aux.call";
const TELEMETRY_LOOKBACK = 200;

/**
 * Module logger for the aux pipeline.
 * @returns the child logger for aux-pipeline
 */
function getLog() {
  return getLogger().child({ module: "aux-pipeline", },);
}

/** One dispatchable aux candidate (a resolved role, or a per-call model pin). */
interface AuxCandidate {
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
async function resolveAuxCandidates(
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
async function orderByRecentTelemetry(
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

/**
 * Call the auxiliary model with the shared AUX policy.
 *
 * Resolves candidates (role chain, or a per-call provider/model pin),
 * filters them through the ToS candidate pool (non-programming surface),
 * orders unpinned candidates by recent per-task telemetry, threads BYO
 * apiKey (user → chat/actor → server), applies a hard timeout per attempt,
 * and records telemetry for every call. Token usage is debited to the
 * shared ledger by `callWithFailover` (BYO ⇒ user pool, else instance).
 * @param task - Name of the calling task (telemetry + logs)
 * @param config - Application config
 * @param db - Kysely instance
 * @param messages - Conversation messages for the auxiliary model
 * @param opts - Per-call options (role, provider/model pin, timeout, temperature, maxTokens, userId, chatId, taskId)
 * @returns Result on success, or null on any failure (timeout, no candidate, all ToS-denied, parse, provider error)
 */
export async function callAux(
  task: AuxTaskName,
  config: Config,
  db: Kysely<DB>,
  messages: GenerationMessage[],
  opts: AuxCallOptions = {},
): Promise<AuxCallResult | null> {
  const {
    role,
    userId,
    chatId,
    taskId,
    provider: pinProvider,
    model: pinModel,
  } = opts;

  // Registry call overrides sit between explicit opts and the global defaults,
  // so a task pins its own sampling shape once (single source) while a caller
  // can still override per call.
  const taskCall = AUX_CLASSIFICATION_TASKS[task].call;
  const timeoutMs = opts.timeoutMs ?? taskCall.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const temperature = opts.temperature ?? taskCall.temperature ?? DEFAULT_TEMPERATURE;
  const maxTokens = opts.maxTokens ?? taskCall.maxTokens ?? DEFAULT_MAX_TOKENS;

  // Candidate construction: per-call model pin > role chain.
  let candidates: AuxCandidate[];
  const isModelPin = pinProvider !== undefined || pinModel !== undefined;
  if (isModelPin) {
    let providerName = pinProvider;
    if (providerName === undefined) {
      const fallback = await resolveAuxCandidates(task, role, config, db,).catch(() => []);
      providerName = fallback[0]?.name;
    }

    const model = pinModel ?? (providerName ? config.generation?.defaultModels?.[providerName] ?? "" : "");
    if (!providerName || !model) { return null; }
    try {
      assertPinnedAdmissible(providerName, config, getNonprogrammingTosAcks(),);
    } catch {
      // Aux contract: a denied pin returns null, never throws.
      return null;
    }

    candidates = [{ name: providerName, model, role: role ?? ModelRole.Auxiliary, source: "default", },];
  } else {
    try {
      candidates = await resolveAuxCandidates(task, role, config, db,);
    } catch {
      return null;
    }

    if (candidates.length === 0) { return null; }

    // ToS pool filter before dispatch (aux = non-programming): restricted
    // unacknowledged candidates are skipped to the next candidate; an
    // emptied pool is this call's null, never a throw into the chat turn.
    try {
      candidates = buildCandidatePool(toTaskSignal(task,), candidates, config, getNonprogrammingTosAcks(),).admitted;
    } catch {
      return null;
    }

    if (candidates.length === 0) { return null; }

    // Explicit role pins bypass the telemetry scorer (existing behavior).
    if (role === undefined) {
      candidates = await orderByRecentTelemetry(task, candidates, db,);
    }
  }

  for (const candidate of candidates) {
    const result = await attemptAuxCandidate(candidate, {
      task,
      taskId: taskId ?? task,
      config,
      db,
      messages,
      userId,
      chatId,
      timeoutMs,
      temperature,
      maxTokens,
    },);

    if (result === "fatal") { return null; }
    if (result !== null) { return result; }
  }

  return null;
}

/** Inputs for one aux dispatch attempt. */
interface AttemptInput {
  task: AuxTaskName;
  taskId: AuxTaskName;
  config: Config;
  db: Kysely<DB>;
  messages: GenerationMessage[];
  userId?: string;
  chatId?: string;
  timeoutMs: number;
  temperature: number;
  maxTokens: number;
}

/**
 * Attempt one aux candidate. Returns the result on success, null on a
 * per-candidate failure (try the next candidate), or "fatal" when the
 * candidate must abort the whole call (undecryptable BYO key).
 * @param candidate - dispatchable candidate
 * @param input - call inputs
 * @returns result, null, or "fatal"
 */
async function attemptAuxCandidate(
  candidate: AuxCandidate,
  input: AttemptInput,
): Promise<AuxCallResult | null | "fatal"> {
  const { task, taskId, config, db, messages, userId, chatId, timeoutMs, temperature, maxTokens, } = input;
  const auxRole: ResolvedModelRole = {
    role: candidate.role,
    provider: candidate.name,
    model: candidate.model,
    source: candidate.source,
  };

  // BYO apiKey parity: user key → chat/actor override → server default
  let apiKey: string | undefined;
  try {
    const resolved = await resolveProvider({
      provider: candidate.name,
      model: candidate.model,
      userId,
      config,
      db,
    },);

    apiKey = resolved.resolvedApiKey;
  } catch (error) {
    // An undecryptable stored key is fatal: proceeding would silently bill
    // the operator for a request the user believed used their own key.
    if (error instanceof ByoKeyDecryptError) { return "fatal"; }
    // Non-fatal — fall back to the provider instance's configured key
  }

  const provider = getProvider(candidate.name,);
  if (!provider) {
    return null;
  }

  const startedAt = Date.now();
  const recordCall = (success: boolean, extra: Record<string, unknown> = {},) => {
    if (!isTelemetryEnabled()) { return; }
    void record(db, {
      eventType: AUX_TELEMETRY_EVENT,
      userId,
      chatId,
      data: {
        task,
        role: candidate.role,
        model: candidate.model,
        provider: candidate.name,
        latencyMs: Date.now() - startedAt,
        success,
        ...extra,
      },
    },);
  };

  // Decision-model transport: a configured classifier role on an
  // OpenAI-compatible base URL tries POST <base>/systemone first; any
  // failure (501, timeout, unconfigured) falls through to the generative
  // auxiliary path below unchanged.
  if (candidate.role === ModelRole.Classifier && candidate.source !== "default") {
    const decided = await tryDecisionTransport({ task, config, auxRole, messages, timeoutMs, },);

    if (decided) {
      const transport: AuxCallResult = { ...decided, latencyMs: Date.now() - startedAt, };

      recordCall(true, { transport: "decision", },);

      return transport;
    }
  }

  try {
    // Aux bypass routed through failover + scheduler: the aux provider
    // joins one ordered list (primary first, same as interactive turns)
    // and dispatch holds a Low slot keyed by the aux provider name.
    // Null on timeout/cancel like before (graceful degradation). The
    // scheduler abort signal is forwarded into the aux request so a timeout
    // cancel aborts the in-flight provider call instead of leaving it running.
    const failover = [{ name: candidate.name, provider, },];
    const mgr = getSchedulerManager();
    const auxId = `${task}:${randomUUID()}`;
    const handle = mgr.submit({
      id: auxId,
      provider: candidate.name,
      priority: PriorityLevel.Low,
      run: (signal,) =>
        callWithFailover(failover, {
          model: candidate.model,
          messages,
          apiKey,
          ledgerUserId: userId,
          params: { temperature, maxTokens, },
          auxTask: taskId ?? task,
          signal,
        },),
    },);

    const response = await withTimeout(handle.result, timeoutMs,);
    if (!response) {
      mgr.cancel(auxId, "aux timeout",);
      // Suppress the handle rejection after cancel — it rejects with the
      // scheduler cancellation error, which is expected here.  The old code
      // threw GenerationCancelledError (caught by this catch) but the aux
      // path gracefully returned null; preserve that contract.
      void handle.result.catch(() => {/* timed out, ignore */},);
      recordCall(false, { error: "timeout", },);
      return null;
    }

    const result: AuxCallResult = {
      content: response.content,
      model: candidate.model,
      provider: candidate.name,
      latencyMs: Date.now() - startedAt,
      promptTokens: response.usage.promptTokens,
      completionTokens: response.usage.completionTokens,
    };

    recordCall(true, {
      promptTokens: result.promptTokens,
      completionTokens: result.completionTokens,
    },);

    return result;
  } catch (error) {
    recordCall(false, { error: asError(error,).message, },);
    getLog().debug("AUX call failed", { task, error: asError(error,).message, },);
    return null;
  }
}

/**
 * Run a promise with a hard timeout. Resolves null if the timeout wins.
 * The timer is cleared once the race settles and unref'd so it never
 * keeps the process alive.
 * @param promise
 * @param ms
 * @returns number
 */
async function withTimeout<T,>(promise: Promise<T>, ms: number,): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve,) => {
    timer = setTimeout(() => resolve(null,), ms,);
    timer.unref?.();
  },);

  try {
    return await Promise.race([promise, timeout,],);
  } finally {
    if (timer) { clearTimeout(timer,); }
  }
}

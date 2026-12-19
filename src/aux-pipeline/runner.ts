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
import { getSchedulerManager, } from "../generation/scheduler";
import { PriorityLevel, } from "../llm";
import { getLogger, } from "../logger";
import { isTelemetryEnabled, record, } from "../telemetry/service";
import { asError, } from "../utils";
import { tryDecisionTransport, } from "./decision-registry";
import { AUX_CLASSIFICATION_TASKS, } from "./template-registry";
import type { AuxCallOptions, AuxCallResult, AuxTaskName, } from "./types";

const DEFAULT_TIMEOUT_MS = 2000;
const DEFAULT_TEMPERATURE = 0;
const DEFAULT_MAX_TOKENS = 100;
const AUX_TELEMETRY_EVENT = "aux.call";

/**
 * Module logger for the aux pipeline.
 * @returns the child logger for aux-pipeline
 */
function getLog() {
  return getLogger().child({ module: "aux-pipeline", },);
}

/**
 * Resolve the model role for an AUX call.
 *
 * Explicit opts.role wins. Otherwise classifier-preferring tasks (per the
 * task registry's `preferClassifier`) try the classifier role (only when
 * actually configured), falling back to auxiliary.
 * @param task - Name of the calling task
 * @param explicitRole - Caller-provided role, if any
 * @param config - Application config
 * @param db - Kysely instance
 * @returns Resolved role, or null when resolution fails
 */
async function resolveAuxRole(
  task: AuxTaskName,
  explicitRole: ModelRole | undefined,
  config: Config,
  db: Kysely<DB>,
): Promise<ResolvedModelRole | null> {
  if (explicitRole !== undefined) {
    return await resolveModelRole(explicitRole, config, db,);
  }

  if (AUX_CLASSIFICATION_TASKS[task].preferClassifier) {
    try {
      const classifier = await resolveModelRole(ModelRole.Classifier, config, db,);
      if (classifier && classifier.source !== "default") {
        return classifier;
      }
    } catch {
      // Unconfigured classifier — fall through to auxiliary
    }
  }

  return await resolveModelRole(ModelRole.Auxiliary, config, db,);
}

/**
 * Call the auxiliary model with the shared AUX policy.
 *
 * Resolves the model role, threads BYO apiKey (user → chat/actor → server),
 * applies a hard timeout, and records telemetry for every call.
 * @param task - Name of the calling task (telemetry + logs)
 * @param config - Application config
 * @param db - Kysely instance
 * @param messages - Conversation messages for the auxiliary model
 * @param opts - Per-call options (role, timeout, temperature, maxTokens, userId, chatId, taskId)
 * @returns Result on success, or null on any failure (timeout, no role, parse, provider error)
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
  } = opts;

  // Registry call overrides sit between explicit opts and the global defaults,
  // so a task pins its own sampling shape once (single source) while a caller
  // can still override per call.
  const taskCall = AUX_CLASSIFICATION_TASKS[task].call;
  const timeoutMs = opts.timeoutMs ?? taskCall.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const temperature = opts.temperature ?? taskCall.temperature ?? DEFAULT_TEMPERATURE;
  const maxTokens = opts.maxTokens ?? taskCall.maxTokens ?? DEFAULT_MAX_TOKENS;

  // Resolve the model role → provider/model; graceful failure => null (BUG-1 fix)
  let auxRole: ResolvedModelRole | null;
  try {
    auxRole = await resolveAuxRole(task, role, config, db,);
  } catch {
    return null;
  }

  if (!auxRole || !auxRole.provider || !auxRole.model) {
    return null;
  }

  // BYO apiKey parity: user key → chat/actor override → server default
  let apiKey: string | undefined;
  try {
    const resolved = await resolveProvider({
      provider: auxRole.provider,
      model: auxRole.model,
      userId,
      config,
      db,
    },);

    apiKey = resolved.resolvedApiKey;
  } catch (error) {
    // An undecryptable stored key is fatal: proceeding would silently bill
    // the operator for a request the user believed used their own key.
    if (error instanceof ByoKeyDecryptError) { return null; }
    // Non-fatal — fall back to the provider instance's configured key
  }

  const provider = getProvider(auxRole.provider,);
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
        role: auxRole.role,
        model: auxRole.model,
        provider: auxRole.provider,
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
  if (auxRole.role === ModelRole.Classifier && auxRole.source !== "default") {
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
    const failover = [{ name: auxRole.provider, provider, },];
    const mgr = getSchedulerManager();
    const auxId = `${task}:${randomUUID()}`;
    const handle = mgr.submit({
      id: auxId,
      provider: auxRole.provider,
      priority: PriorityLevel.Low,
      run: (signal,) =>
        callWithFailover(failover, {
          model: auxRole.model,
          messages,
          apiKey,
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
      model: auxRole.model,
      provider: auxRole.provider,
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

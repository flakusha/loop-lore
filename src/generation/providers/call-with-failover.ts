// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/generation/providers/call-with-failover.ts — circuit-breaker failover
//
// Extracted from registry.ts (size gate). Tries providers in order, records
// circuit-breaker outcomes, and preserves cancellation semantics.
import { CancelReason, CancelSource, } from "../../db/enums";
import { recordExecRun, } from "../../harness/exec-recorder";
import {
  classifyLimitHit,
  emitLimitHit as emitLimitHitEvent,
  limitHitResetAt,
} from "../../integrations/harness/limit-hit-event";
import { toDate, } from "../../utils/date";
import { GenerationCancelledError, } from "../cancellation-actions/error";
import {
  classifyRefusal,
  recordRefusalClassification,
} from "../refusal-classifier";
import type { RefusalCounterRecord, } from "../refusal-classifier";
import { recordGenerationOutcome, } from "../routing/generation-history";
import { emitLimitHit, } from "../routing/limit-hit";
import { toHarnessTaskType, } from "../routing/task-signal";
import { poolScopeFor, sharedTokenLedger, } from "../routing/token-ledger";
import { circuitBreaker, } from "./circuit-breaker";
import { RerouteBudgetExhaustedError, } from "./reroute-budget";
import type { ChunkEvent, FailoverEntry, GenerateRequest, GenerateResponse, } from "./types";
import { ProviderRateLimitError, } from "./types";

/**
 * In-memory per-`provider|model` likely-refusal counts for completed replies.
 * Telemetry only this slice: nothing reads these counts to reroute, and they
 * are intentionally not persisted — persistence is the follow-up once a
 * consumer (refusal-aware fallback ordering) exists.
 */
let refusalCounters: RefusalCounterRecord = {};

/** Snapshot of the in-memory refusal counters (copy; safe to hold onto). */
export function getRefusalCounters(): RefusalCounterRecord {
  return { ...refusalCounters, };
}

/**
 * Call a provider with circuit breaker failover.
 *
 * Tries providers in order: primary → configured fallback list.
 * Skips providers whose circuit is open.
 * Records success/failure in circuit breaker.
 * Respects Retry-After headers from ProviderRateLimitError.
 *
 * When `req.harness` is set, one exec-log record is written per call — on the
 * success path and once for the final failure — so the harness log has a real
 * writer. Omitting it preserves the exact pre-harness behavior.
 * @param providers
 * @param req
 * @param handler
 * @throws {Error}
 * @throws {Error}
 * @throws {Error}
 * @returns {Promise<GenerateResponse>}
 */
export async function callWithFailover(
  providers: FailoverEntry[],
  req: GenerateRequest,
  handler?: (chunk: ChunkEvent,) => void,
): Promise<GenerateResponse> {
  const errors: string[] = [];
  const startedAt = Date.now();
  const harness = req.harness;
  const budget = harness?.rerouteBudget;
  const toolNames = (req.tools ?? []).map((t,) => t.function.name);

  // A chunk already delivered to the caller cannot be un-sent. Track emission
  // so a mid-stream failure aborts the chain instead of appending a second,
  // complete reply from a fallback (mirrors PeerWorkPartialOutputError).
  let emitted = false;
  // One metadata-only limit-hit event per call, even across failover attempts.
  let limitHitEmitted = false;
  const trackedHandler = handler === undefined
    ? undefined
    : (chunk: ChunkEvent,) => {
      emitted = true;
      handler(chunk,);
    };

  // One log line per call, on every path. `name` is the provider that actually
  // served (or last failed) the request, not the first one tried.
  const logRun = (
    opts: {
      name: string;
      result: "ok" | "error" | "cancelled";
      error: string | null;
      usage?: GenerateResponse["usage"];
      /** Entry model actually dispatched; defaults to the request model. */
      model?: string;
    },
  ): void => {
    const { name, result, error, usage, } = opts;
    if (harness === undefined) { return; }
    recordExecRun({
      taskType: harness.taskType === undefined
        ? "other"
        : toHarnessTaskType(harness.taskType,),
      model: opts.model ?? req.model,
      runMs: Date.now() - startedAt,
      result,
      usage: usage === undefined ? undefined : {
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
      },
      error,
      tools: toolNames,
      task: harness.task ?? name,
      // Undefined when the dispatch site had no turn in scope; the record
      // coalesces it to null rather than inventing a correlation id.
      turnId: harness.turnId,
      pattern: harness.pattern,
      patternDetail: harness.patternDetail,
      // Null cost unless the provider publishes costPer1kTokens — never a
      // fabricated price.
      costPer1kTokens: providers.find((p,) => p.name === name)?.provider.capabilities.costPer1kTokens,
    },);
  };

  for (const { name, provider: prov, model: entryModel, } of providers) {
    // Per-model candidates get their own breaker lane (provider|model);
    // the instance-default entry keeps the plain provider key so
    // existing breaker state and diagnostics keyed by name are preserved.
    const breakerKey = entryModel === undefined ? name : `${name}|${entryModel}`;
    const attemptModel = entryModel ?? req.model;
    if (!circuitBreaker.allowRequest(breakerKey,)) {
      const state = circuitBreaker.getState(breakerKey,);
      const remaining = state?.cooldownRemainingMs ?? 0;
      errors.push(`${name}: circuit open (${Math.ceil(remaining / 1000,)}s cooldown remaining)`,);
      continue;
    }

    if (budget !== undefined) {
      const admission = budget.tryAttempt();
      if (!admission.admitted) {
        const stopped = new RerouteBudgetExhaustedError({
          reason: admission.reason,
          maxAttempts: budget.maxAttempts,
          quotaOutcome: admission.quotaOutcome,
          availableAtMs: admission.availableAtMs,
        },);

        logRun({ name, result: "error", error: stopped.message, model: attemptModel, },);
        // A fresh quota report is as final as a spent cap: no other candidate
        // gets admitted on this turn.
        throw stopped;
      }
    }

    // Per-attempt credential: a BYO key resolved once for the primary must
    // never travel to another vendor's HTTP endpoint. Without a resolver the
    // request is dispatched verbatim (server keys are legitimately shared).
    const withEntryModel = entryModel === undefined ? req : { ...req, model: entryModel, };
    const attempt = req.resolveApiKey === undefined
      ? withEntryModel
      : { ...withEntryModel, apiKey: await req.resolveApiKey(name,), };

    try {
      const response = trackedHandler
        ? await prov.stream(attempt, trackedHandler,)
        : await prov.complete(attempt,);

      circuitBreaker.onSuccess(breakerKey,);
      recordGenerationOutcome({ provider: name, model: entryModel, ok: true, },);
      // Shared token ledger (Slice 8): BYO attempt (per-attempt apiKey +
      // ledgerUserId) debits the user pool, never the instance pool; aux
      // dispatches funnel through here too, so this is the single debit point.
      sharedTokenLedger.record({
        scope: poolScopeFor(req.ledgerUserId, attempt.apiKey,),
        provider: name,
        model: attemptModel,
        tokens: (response.usage?.promptTokens ?? 0) + (response.usage?.completionTokens ?? 0),
      },);

      // Behaviour-neutral refusal telemetry (pyre §2.4 first slice): classify
      // the completed reply and bump the in-memory counter only. Never
      // reroutes, never reorders fallback, never alters the returned text.
      // classifyRefusal is total on strings; the typeof guard keeps a rogue
      // provider returning non-string content from breaking generation.
      if (typeof response?.content === "string") {
        refusalCounters = recordRefusalClassification(
          refusalCounters,
          name,
          attemptModel,
          classifyRefusal(response.content,),
        );
      }

      logRun({ name, result: "ok", error: null, usage: response.usage, model: attemptModel, },);
      return response;
    } catch (error) {
      const err = error as Error & { retryable?: boolean; retryAfter?: number; statusCode?: number };
      // A cancelled generation is not a provider failure: never count it
      // against the circuit breaker and never restart the request on a
      // fallback provider — a throw during an aborted stream must
      // propagate the cancellation to the caller.
      if (req.signal?.aborted) {
        // A user cancel is a real outcome worth a log line, but it is NOT a
        // provider failure — never count it against the circuit breaker and
        // never restart the request on a fallback provider.
        logRun({ name, result: "cancelled", error: err.message, model: attemptModel, },);
        const reason: unknown = req.signal.reason;
        if (reason instanceof GenerationCancelledError) { throw reason; }
        throw new GenerationCancelledError(CancelReason.UserCancel, CancelSource.User, err.message, {
          cause: err,
        },);
      }

      if (!limitHitEmitted && (err instanceof ProviderRateLimitError || err.statusCode === 429)) {
        emitLimitHit({
          reason: "rate_limited",
          provider: name,
          model: attemptModel,
          task: req.harness?.taskType ?? "other",
          ...(req.harness?.turnId === undefined ? {} : { turnId: req.harness.turnId, }),
          resetAtMs: err.retryAfter === undefined ? null : Date.now() + err.retryAfter * 1000,
        },);

        limitHitEmitted = true;
        // Fold the quota report into the shared ledger so AUTO routing
        // excludes this (provider, model) until the window resets.
        sharedTokenLedger.applyUsageReports({
          scope: poolScopeFor(req.ledgerUserId, attempt.apiKey,),
          provider: name,
          model: attemptModel,
          reports: [{
            status: "exhausted",
            resetsAt: err.retryAfter === undefined ? null : toDate(Date.now() + err.retryAfter * 1000,).toISOString(),
          },],
        },);
      }

      circuitBreaker.onFailure(breakerKey, err.retryAfter ? err.retryAfter * 1000 : undefined,);
      recordGenerationOutcome({ provider: name, model: entryModel, ok: false, },);
      const limitReason = classifyLimitHit(error,);
      if (limitReason !== undefined && harness !== undefined) {
        emitLimitHitEvent(harness.limitHitSink, {
          reason: limitReason,
          provider: name,
          model: attemptModel,
          task: harness.task ?? name,
          turnId: harness.turnId,
          resetAt: limitHitResetAt(error,),
        },);
      }

      if (emitted) {
        // The caller owns the partial output; a fallback would duplicate it.
        logRun({ name, result: "error", error: err.message, model: attemptModel, },);
        throw error;
      }

      errors.push(
        limitReason === undefined
          ? `${name}: ${err.message}`
          : `${name}: ${err.message} [limit_hit=${limitReason}]`,
      );
    }
  }

  const failure = `All providers failed: ${errors.join("; ",)}`;
  // Attribute the total failure to the last provider tried, or to the model's
  // own name when the list was empty — "one log line per call, on every path"
  // has to hold on the empty-list throw too, not just the exhausted one.
  logRun({ name: providers[providers.length - 1]?.name ?? req.model, result: "error", error: failure, },);
  throw new Error(failure,);
}

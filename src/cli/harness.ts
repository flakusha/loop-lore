// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 273

/**
 * Headless harness read/operator surface behind `lolo harness`. Only existing
 * v1 endpoints are called; mutations require `--yes` at the CLI dispatch, and
 * nothing here boots the TUI or writes config.
 */

import { readSessionToken, } from "../auth/session-token";
import { safeJsonParse, safeJsonStringify, } from "../utils";
import { resolveApiBase, } from "../utils/api-base";
import type { HeadlessResult, } from "./headless";

const DEFAULT_API_BASE = process.env.LOOP_LORE_API_BASE_URL ?? "http://localhost:3000";

/** Optional API base and explicit token (stored session token otherwise). */
export interface HarnessOptions {
  apiBase?: string;
  token?: string;
}

/** Optional query values for the run and queue listings. */
export interface HarnessListOptions extends HarnessOptions {
  limit?: string;
  batchId?: string;
  taskType?: string;
  result?: string;
  turnId?: string;
}

/** Mutation target; the CLI gate for `--yes` lives in bin/lolo.ts. */
export interface HarnessTargetOptions extends HarnessOptions {
  id: string;
}

type FetchFn = typeof fetch;
let _fetch: FetchFn = fetch;

/**
 * Swap the HTTP client (tests only).
 * @param fn - replacement for global fetch.
 */
export function setHarnessFetch(fn: FetchFn,): void {
  _fetch = fn;
}

/**
 * One authenticated call. Error text comes from the server body; the token is
 * never echoed back.
 * @param path - versioned API path, including any query.
 * @param options - base/token overrides.
 * @param method - HTTP method.
 * @param body - optional JSON body.
 * @returns the parsed result envelope.
 */
async function call<T,>(
  path: string,
  options: HarnessOptions,
  method: "GET" | "POST" | "PUT" = "GET",
  body?: unknown,
): Promise<HeadlessResult<T>> {
  const token = options.token ?? readSessionToken();
  const headers: Record<string, string> = { Accept: "application/json", };
  if (token) { headers.Authorization = `Bearer ${token}`; }
  if (body !== undefined) { headers["Content-Type"] = "application/json"; }

  let serializedBody: string | undefined;
  if (body !== undefined) {
    const serialized = safeJsonStringify(body,);
    if (!serialized.ok) { return { ok: false, error: serialized.error.message, }; }
    serializedBody = serialized.value;
  }

  let response: Response;
  try {
    response = await _fetch(`${resolveApiBase(DEFAULT_API_BASE, options.apiBase,)}${path}`, {
      method,
      headers,
      body: serializedBody,
      signal: AbortSignal.timeout(30_000,),
    },);
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }

  const text = await response.text().catch(() => "");
  if (!response.ok) {
    const parsed = safeJsonParse<{ error?: string }>(text,);
    return {
      ok: false,
      error: parsed.ok && parsed.value.error ? parsed.value.error : `HTTP ${response.status}`,
      status: response.status,
    };
  }

  const parsed = safeJsonParse<T>(text,);
  return parsed.ok
    ? { ok: true, data: parsed.value, }
    : { ok: false, error: "Response body is not valid JSON", status: response.status, };
}

/**
 * @param options - token/base resolution plus optional run filters.
 * @returns the harness run summaries.
 */
export function harnessRuns(options: HarnessListOptions = {},): Promise<HeadlessResult<unknown>> {
  const params = new URLSearchParams();
  for (
    const [key, value,] of [
      ["limit", options.limit,],
      ["taskType", options.taskType,],
      ["result", options.result,],
      ["turnId", options.turnId,],
    ] as const
  ) {
    if (value !== undefined) { params.set(key, value,); }
  }

  const query = params.toString();
  return call(`/api/v1/harness/runs${query ? `?${query}` : ""}`, options,);
}

/**
 * @param options - token/base resolution and the run id.
 * @returns one harness run detail.
 */
export function harnessRun(
  options: HarnessOptions & { runId: string },
): Promise<HeadlessResult<unknown>> {
  return call(`/api/v1/harness/runs/${encodeURIComponent(options.runId,)}`, options,);
}

/**
 * @param options - token/base resolution.
 * @returns harness run totals by result/task type.
 */
export function harnessStats(options: HarnessOptions = {},): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/stats", options,);
}

/**
 * @param options - token/base resolution.
 * @returns per-profile usage windows and breaker state.
 */
export function harnessUsage(options: HarnessOptions = {},): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/usage", options,);
}

/**
 * @param options - token/base resolution.
 * @returns pending harness permission asks visible to this principal.
 */
export function harnessPermissions(options: HarnessOptions = {},): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/permissions", options,);
}

/**
 * @param options - token/base resolution plus optional queue filters.
 * @returns queued turns and queue occupancy.
 */
export function harnessQueue(options: HarnessListOptions = {},): Promise<HeadlessResult<unknown>> {
  const params = new URLSearchParams();
  for (
    const [key, value,] of [
      ["limit", options.limit,],
      ["batchId", options.batchId,],
    ] as const
  ) {
    if (value !== undefined) { params.set(key, value,); }
  }

  const query = params.toString();
  return call(`/api/v1/harness/queue${query ? `?${query}` : ""}`, options,);
}

/**
 * @param options - token/base resolution.
 * @returns pending root-change escalation requests (no auto-approval).
 */
export function harnessEscalations(options: HarnessOptions = {},): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/escalations", options,);
}

/**
 * @param options - token/base resolution and the queued turn id.
 * @returns the server's cancel acknowledgement.
 */
export function cancelQueueTurn(
  options: HarnessTargetOptions,
): Promise<HeadlessResult<unknown>> {
  return call(`/api/v1/harness/queue/turns/${encodeURIComponent(options.id,)}/cancel`, options, "POST",);
}

/**
 * @param options - token/base resolution, escalation id and admin decision.
 * @returns the server's decision acknowledgement.
 */
export function decideEscalation(
  options: HarnessTargetOptions & { decision: "approve" | "deny" },
): Promise<HeadlessResult<unknown>> {
  return call(
    `/api/v1/harness/escalations/${encodeURIComponent(options.id,)}/${options.decision}`,
    options,
    "POST",
  );
}

/** One harness queue turn to enqueue. */
export interface HarnessEnqueueTurn {
  profile: string;
  prompt: string;
  chatId: string;
  actorId: string;
  turnKey?: string;
  personaId?: string;
  model?: string;
  effort?: "low" | "medium" | "high" | "max";
  priority?: number;
}

/**
 * @param options - token/base resolution and enqueue payload.
 * @returns the server's accepted batch/turn ids.
 */
export function enqueueHarnessTurn(
  options: HarnessOptions & { turns: HarnessEnqueueTurn[]; batchId?: string },
): Promise<HeadlessResult<unknown>> {
  const body: Record<string, unknown> = { turns: options.turns, };
  if (options.batchId !== undefined) { body.batchId = options.batchId; }
  return call("/api/v1/harness/queue", options, "POST", body,);
}

/**
 * @param options - token/base resolution, queued turn id and new priority.
 * @returns the server's acknowledgement.
 */
export function reprioritiseQueueTurn(
  options: HarnessTargetOptions & { priority: number },
): Promise<HeadlessResult<unknown>> {
  return call(
    `/api/v1/harness/queue/turns/${encodeURIComponent(options.id,)}/priority`,
    options,
    "POST",
    { priority: options.priority, },
  );
}

/**
 * @param options - token/base resolution, queued turn id and optional reason.
 * @returns the server's acknowledgement.
 */
export function interruptQueueTurn(
  options: HarnessTargetOptions & { reason?: string },
): Promise<HeadlessResult<unknown>> {
  const body = options.reason === undefined ? undefined : { reason: options.reason, };
  return call(
    `/api/v1/harness/queue/turns/${encodeURIComponent(options.id,)}/interrupt`,
    options,
    "POST",
    body,
  );
}

/**
 * @param options - token/base resolution and live/queued turn id to cancel directly.
 * @returns the server's cancel outcome.
 */
export function cancelHarnessTurn(
  options: HarnessTargetOptions & { chatId?: string },
): Promise<HeadlessResult<unknown>> {
  const body = options.chatId === undefined ? {} : { chatId: options.chatId, };
  return call(
    `/api/v1/harness/turns/${encodeURIComponent(options.id,)}/cancel`,
    options,
    "POST",
    body,
  );
}

/**
 * @param options - token/base resolution.
 * @returns discovered harness models merged with capability metadata.
 */
export function harnessModels(options: HarnessOptions = {},): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/models", options,);
}

/**
 * @param options - token/base resolution.
 * @returns the harness admin settings view.
 */
export function harnessSettingsGet(options: HarnessOptions = {},): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/settings", options,);
}

/**
 * @param options - token/base resolution and the settings patch body.
 * @returns the refreshed harness admin settings view.
 */
export function harnessSettingsSet(
  options: HarnessOptions & { body: Record<string, unknown> },
): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/settings", options, "PUT", options.body,);
}

/**
 * @param options - token/base resolution plus optional report filters.
 * @returns this instance's tooling reports.
 */
export function harnessReports(
  options: HarnessOptions & {
    limit?: string;
    offset?: string;
    source?: string;
    category?: string;
    tool?: string;
    dedupeKey?: string;
  } = {},
): Promise<HeadlessResult<unknown>> {
  const params = new URLSearchParams();
  for (
    const [key, value,] of [
      ["limit", options.limit,],
      ["offset", options.offset,],
      ["source", options.source,],
      ["category", options.category,],
      ["tool", options.tool,],
      ["dedupe_key", options.dedupeKey,],
    ] as const
  ) {
    if (value !== undefined) { params.set(key, value,); }
  }

  const query = params.toString();
  return call(`/api/v1/harness/reports${query ? `?${query}` : ""}`, options,);
}

/**
 * @param options - token/base resolution and report body.
 * @returns the stored/deduped report acknowledgement.
 */
export function harnessReportPost(
  options: HarnessOptions & { body: Record<string, unknown> },
): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/reports", options, "POST", options.body,);
}

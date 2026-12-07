// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Headless harness read/operator surface behind `lolo harness`. Only existing
 * v1 endpoints are called; mutations require `--yes` at the CLI dispatch, and
 * nothing here boots the TUI or writes config.
 */

import { readSessionToken, } from "../auth/session-token";
import { safeJsonParse, } from "../utils";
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
  taskType?: string;
  result?: string;
  turnId?: string;
  batchId?: string;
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
 * only ever sent in the Authorization header.
 * @param path - path under the API base, including its query string.
 * @param options - explicit token/API base, or stored token/env base.
 * @param method - GET for reads, POST for the two explicit mutations.
 * @returns the parsed body, or an error carrying the server's message/status.
 */
async function call<T,>(
  path: string,
  options: HarnessOptions,
  method: "GET" | "POST" = "GET",
): Promise<HeadlessResult<T>> {
  const token = options.token ?? readSessionToken();
  const headers: Record<string, string> = { Accept: "application/json", };
  if (token) { headers.Authorization = `Bearer ${token}`; }

  let response: Response;
  try {
    response = await _fetch(`${resolveApiBase(DEFAULT_API_BASE, options.apiBase,)}${path}`, {
      method,
      headers,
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

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared option types, fetch seam and authenticated JSON call for the
 * headless `lolo harness` client (split from harness.ts to keep both files
 * under the repository file-size budget).
 */

import { readSessionToken, } from "../auth/session-token";
import { isRecord, safeJsonParse, safeJsonStringify, } from "../utils";
import { resolveApiBase, } from "../utils/api-base";
import type { HeadlessResult, } from "./headless";

const DEFAULT_API_BASE = process.env.LOOP_LORE_API_BASE_URL ?? "http://localhost:3000";

/** Optional API base and explicit token (stored session token otherwise). */
export interface HarnessOptions {
  apiBase?: string;
  token?: string;
  /** Per-request abort timeout in milliseconds (default 30_000). */
  timeoutMs?: number;
}

/** Optional query values for the run and queue listings. */
export interface HarnessListOptions extends HarnessOptions {
  limit?: string;
  batchId?: string;
  taskType?: string;
  result?: string;
  turnId?: string;
  model?: string;
  profile?: string;
  status?: string;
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
function authHeaders(options: HarnessOptions, accept: string,): Record<string, string> {
  const token = options.token ?? readSessionToken();
  const headers: Record<string, string> = { Accept: accept, };
  if (token) { headers.Authorization = `Bearer ${token}`; }
  return headers;
}

/** Error arm for a non-2xx response; server text wins over the HTTP status. */
async function responseError(
  response: Response,
): Promise<{ ok: false; error: string; status?: number }> {
  const text = await response.text().catch(() => "");
  const parsed = safeJsonParse<{ error?: string }>(text,);
  return {
    ok: false,
    error: parsed.ok && parsed.value.error ? parsed.value.error : `HTTP ${response.status}`,
    status: response.status,
  };
}

/** Send one authenticated request; non-2xx answers become an error arm. */
async function request(
  path: string,
  options: HarnessOptions,
  method: "GET" | "POST" | "PUT" | "DELETE",
  body?: unknown,
): Promise<{ ok: true; response: Response } | { ok: false; error: string; status?: number }> {
  const headers = authHeaders(options, "application/json",);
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
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000,),
    },);
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }

  if (!response.ok) { return responseError(response,); }
  return { ok: true, response, };
}

/**
 * Open an authenticated SSE stream. The caller owns the abort signal and its
 * timeout; no request timeout is added here.
 * @param path - versioned API path, including any query.
 * @param options - base/token overrides plus the caller's abort signal.
 * @returns the raw streaming response or the server error arm.
 */
export async function openHarnessStream(
  path: string,
  options: HarnessOptions & { signal?: AbortSignal },
): Promise<{ ok: true; response: Response } | { ok: false; error: string; status?: number }> {
  let response: Response;
  try {
    response = await _fetch(`${resolveApiBase(DEFAULT_API_BASE, options.apiBase,)}${path}`, {
      method: "GET",
      headers: authHeaders(options, "text/event-stream",),
      signal: options.signal,
    },);
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }

  if (!response.ok) { return responseError(response,); }
  return { ok: true, response, };
}

export async function call<T,>(
  path: string,
  options: HarnessOptions,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
): Promise<HeadlessResult<T>> {
  const sent = await request(path, options, method, body,);
  if (!sent.ok) { return sent; }

  const text = await sent.response.text().catch(() => "");
  const parsed = safeJsonParse<T>(text,);
  return parsed.ok
    ? { ok: true, data: parsed.value, }
    : { ok: false, error: "Response body is not valid JSON", status: sent.response.status, };
}

/**
 * One authenticated call returning the raw body text (e.g. Prometheus metrics).
 * @param path - request path.
 * @param options - token/base resolution.
 * @param method - HTTP method.
 * @param body - optional JSON body.
 * @returns the body text or the server error.
 */
export async function callText(
  path: string,
  options: HarnessOptions,
  method: "GET" | "POST" | "PUT" = "GET",
  body?: unknown,
): Promise<HeadlessResult<string>> {
  const sent = await request(path, options, method, body,);
  if (!sent.ok) { return sent; }

  const text = await sent.response.text().catch(() => "");
  return { ok: true, data: text, };
}

/** Optional worktree status filter. */
export interface HarnessWorktreeStatusOptions extends HarnessOptions {
  worktree?: string;
}

/** Query values for the read-only preflight call. */
export interface HarnessWorktreePreflightOptions extends HarnessOptions {
  worktree?: string;
  branch?: string;
  action?: string;
  base?: string;
}

function querySuffix(entries: [string, string | undefined,][],): string {
  const params = new URLSearchParams();
  for (const [key, value,] of entries) {
    if (value !== undefined && value !== "") { params.set(key, value,); }
  }

  const query = params.toString();
  return query === "" ? "" : `?${query}`;
}

async function callAgentData(
  path: string,
  options: HarnessOptions,
): Promise<HeadlessResult<unknown>> {
  const result = await call<unknown>(path, options,);
  if (!result.ok) { return result; }
  return isRecord(result.data,) && "data" in result.data
    ? { ok: true, data: result.data.data, }
    : result;
}

/**
 * Read the agent worktree/finalize/ledger status report.
 * @param options - token/base resolution plus an optional worktree identifier.
 * @returns the typed status report or the server error.
 */
export function harnessWorktreeStatus(
  options: HarnessWorktreeStatusOptions = {},
): Promise<HeadlessResult<unknown>> {
  return callAgentData(
    `/api/v1/agent/worktrees/status${querySuffix([["worktree", options.worktree,],],)}`,
    options,
  );
}

/**
 * Read the typed preflight decision for a worktree action or spawn.
 * @param options - token/base resolution plus worktree/branch/action/base filters.
 * @returns the preflight result or the server error.
 */
export function harnessWorktreePreflight(
  options: HarnessWorktreePreflightOptions = {},
): Promise<HeadlessResult<unknown>> {
  const query = querySuffix([
    ["worktree", options.worktree,],
    ["branch", options.branch,],
    ["action", options.action,],
    ["base", options.base,],
  ],);

  return callAgentData(`/api/v1/agent/worktrees/preflight${query}`, options,);
}

function fallbackJson(data: unknown,): string {
  const value = safeJsonStringify(data,);
  return value.ok ? value.value : "null";
}

/**
 * Compact human rendering of a worktree status report.
 * @param data - API `data` payload.
 * @returns one header line plus one line per worktree + next-action hint.
 */
export function formatWorktreeStatusHuman(data: unknown,): string {
  if (!isRecord(data,) || !Array.isArray(data.worktrees,)) { return fallbackJson(data,); }
  const gpg = isRecord(data.gpg,) && typeof data.gpg.state === "string" ? data.gpg.state : "unknown";
  const slots = isRecord(data.slots,) ? (data.slots.busy === true ? "busy" : "free") : "unknown";
  const lines = [
    `repo: ${String(data.repoRoot ?? "",)}  base: ${String(data.base ?? "",)}  gpg: ${gpg}  slots: ${slots}`,
  ];

  for (const item of data.worktrees) {
    if (!isRecord(item,)) { continue; }
    const dirtyTotal = isRecord(item.dirty,) && typeof item.dirty.total === "number" ? item.dirty.total : 0;
    const check = isRecord(item.lastCheck,)
      ? (item.lastCheck.passed === true ? "pass" : item.lastCheck.passed === false ? "fail" : "tbd")
      : "none";

    const ledger = isRecord(item.ledger,) && typeof item.ledger.lastAt === "string" ? item.ledger.lastAt : "none";
    lines.push(
      `  ${String(item.state ?? "unknown",)}  ${String(item.name ?? "",)}  branch=${String(item.branch ?? "-",)}  +${
        String(item.ahead ?? "?",)
      }/-${String(item.behind ?? "?",)}  ${
        dirtyTotal === 0 ? "clean" : `dirty:${dirtyTotal}`
      }  check=${check}  ledger=${ledger}`,
    );

    if (typeof item.nextAction === "string" && item.nextAction.length > 0) {
      lines.push(`    next: ${item.nextAction}`,);
    }
  }

  return lines.join("\n",);
}

/**
 * Compact human rendering of a preflight result.
 * @param data - API `data` payload.
 * @returns header + next-action + blocker/warning lines.
 */
export function formatWorktreePreflightHuman(data: unknown,): string {
  if (!isRecord(data,)) { return fallbackJson(data,); }
  const target = isRecord(data.target,)
    ? (data.target.kind === "spawn"
      ? `spawn ${String(data.target.branch ?? "",)}`
      : String(data.target.name ?? "",))
    : "?";

  const lines = [
    `preflight: ${data.ok === true ? "ready" : "refused"}  state=${String(data.state ?? "unknown",)}  action=${
      String(data.action ?? "",)
    }  target=${target}`,
  ];

  if (typeof data.nextAction === "string") { lines.push(`  next: ${data.nextAction}`,); }
  if (Array.isArray(data.blockers,)) {
    for (const blocker of data.blockers) {
      if (isRecord(blocker,)) {
        lines.push(`  blocker: ${String(blocker.state ?? "",)}: ${String(blocker.message ?? "",)}`,);
      }
    }
  }

  if (Array.isArray(data.warnings,)) {
    for (const warning of data.warnings) { lines.push(`  warning: ${String(warning,)}`,); }
  }

  return lines.join("\n",);
}

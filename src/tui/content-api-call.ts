// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Transport seam for the TUI content/asset HTTP layer, split out of
 * `content-api.ts` so the endpoint module and the seam stay under the size
 * budget. Clones the admin-status/account seams (Result + setFetch +
 * sanitizeReason).
 */

import { safeFetch as _realFetch, } from "../utils";
import type { FetchFailure, } from "../utils/safe-fetch/types";

import { API_BASE, } from "./chat/api";

/** Result shape shared by every content call. */
export type ContentResult<T,> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number };

/** A loosely-typed server row; renderers pick the fields they show. */
export type ContentRow = Record<string, unknown>;

let _fetch = _realFetch;

/** @param fn - replacement for the real `safeFetch` (test seam) */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** Server reasons are untrusted text: strip markup, bound length (account-api clone). */
function sanitizeReason(text: string,): string | undefined {
  const value = text.replace(/<[^>]*>/g, "",).replace(/\s+/g, " ",).trim();
  if (!value) { return undefined; }
  return value.length > 200 ? `${value.slice(0, 200,)}…` : value;
}

/** @param error - failed fetch, whose body is present only when opted in */
function serverReason(error: Error,): string | undefined {
  const body = (error as FetchFailure).body;
  if (typeof body === "string") { return body; }
  if (body !== null && typeof body === "object" && "error" in body && typeof body.error === "string") {
    return body.error;
  }

  if (body !== null && typeof body === "object" && "message" in body && typeof body.message === "string") {
    return body.message;
  }

  return undefined;
}

/** @param status - HTTP status, when the server answered */
function failure<T,>(status: number | undefined, reason?: string,): ContentResult<T> {
  if (status === 401) { return { ok: false, error: "Session expired — sign in again", status, }; }
  const message = sanitizeReason(reason ?? "",) ?? (status !== undefined ? `HTTP ${status}` : "request failed");
  return { ok: false, error: message, status, };
}

interface CallOptions {
  method?: string;
  body?: unknown;
}

/** One authenticated call under /api/v1; unwraps a `{ data }` envelope when present. */
export async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  options: CallOptions = {},
): Promise<ContentResult<T>> {
  try {
    const result = await _fetch<unknown>(`${API_BASE}/api/v1${path}`, {
      method: options.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      body: options.body,
      includeErrorBody: true,
      handle401: false,
    },);

    if (!result.ok) { return failure(result.status, serverReason(result.error,),); }
    const payload: unknown = result.data;
    let data: unknown = payload;
    if (payload !== null && typeof payload === "object" && "data" in payload) {
      data = payload.data;
    }

    return { ok: true, data: data as T, };
  } catch {
    return { ok: false, error: "request failed", };
  }
}

/** @param data - payload after envelope unwrap */
function rows(data: unknown, key: string,): ContentRow[] {
  if (Array.isArray(data,)) { return data as ContentRow[]; }
  if (data !== null && typeof data === "object" && key in data) {
    const value: unknown = Reflect.get(data, key,);
    if (Array.isArray(value,)) { return value as ContentRow[]; }
  }

  return [];
}

/** List call whose payload nests rows under `key` (or is a bare array). */
export async function listRows(
  path: string,
  sessionToken: string | undefined,
  key: string,
): Promise<ContentResult<ContentRow[]>> {
  const result = await call<unknown>(path, sessionToken,);
  return result.ok ? { ok: true, data: rows(result.data, key,), } : result;
}

/** @param value - raw query value */
export function qs(value: string | undefined, name: string,): string {
  return value ? `&${name}=${encodeURIComponent(value,)}` : "";
}

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Transport seam for the RPG-world HTTP layer, split out of `rpg-world-api.ts`
 * so the endpoint module and the seam stay under the size budget. Clones the
 * `content-api.ts` seam: `setFetch` test swap, `{ ok }` Result envelope,
 * `/api/v1` prefix (backend defaults `/api`, mounted `/api/v1`).
 */
import { type FetchFailure, safeFetch as _realFetch, } from "../utils";
import { API_BASE, } from "./chat/api";

/** Result shape shared by every call. */
export type RpgWorldResult<T,> = { ok: true; data: T } | { ok: false; error: string; status?: number };

/** A loosely-typed server row; renderers pick the fields they show. */
export type RpgWorldRow = Record<string, unknown>;

let _fetch = _realFetch;

/** @param fn - replacement for the real `safeFetch` (test seam) */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** Server reasons are untrusted text: strip markup, bound length (content-api clone). */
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
function failure<T,>(status: number | undefined, reason?: string,): RpgWorldResult<T> {
  if (status === 401) { return { ok: false, error: "Session expired — sign in again", status, }; }
  return {
    ok: false,
    error: sanitizeReason(reason ?? "",) ?? (status !== undefined ? `HTTP ${status}` : "request failed"),
    status,
  };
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
): Promise<RpgWorldResult<T>> {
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
    const data = payload !== null && typeof payload === "object" && "data" in payload ? payload.data : payload;
    return { ok: true, data: data as T, };
  } catch {
    return { ok: false, error: "request failed", };
  }
}

/** @param data - payload after envelope unwrap */
function rows(data: unknown, key: string,): RpgWorldRow[] {
  if (Array.isArray(data,)) { return data as RpgWorldRow[]; }
  if (data !== null && typeof data === "object" && key in data) {
    const value: unknown = Reflect.get(data, key,);
    if (Array.isArray(value,)) { return value as RpgWorldRow[]; }
  }

  return [];
}

/** List call whose payload nests rows under `key` (or is a bare array). */
export async function listRows(
  path: string,
  sessionToken: string | undefined,
  key: string,
): Promise<RpgWorldResult<RpgWorldRow[]>> {
  const result = await call<unknown>(path, sessionToken,);
  return result.ok ? { ok: true, data: rows(result.data, key,), } : result;
}

/** @param value - raw query value */
export function qs(value: string | number | undefined, name: string,): string {
  return value !== undefined && value !== "" ? `&${name}=${encodeURIComponent(String(value,),)}` : "";
}

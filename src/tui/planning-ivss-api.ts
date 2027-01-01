// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI read-only HTTP layer for planning + IVSS authoring surfaces.
 * Routes (mounted under /api/v1 in src/routes/v1/base-surface.ts):
 *   GET /api/v1/plans, GET /api/v1/plans/:id, GET /api/v1/plans/:id/links
 *   GET /api/v1/ivss/scenarios, GET /api/v1/ivss/scenarios/:id
 */
import { safeFetch as _realFetch, } from "../utils";
import { API_BASE, } from "./chat";

/** Result shape shared by every planning/IVSS call. */
export type PlanningIvssResult<T,> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number };

/** A loosely-typed server row; renderers pick the fields they show. */
export type PlanningIvssRow = Record<string, unknown>;

let _fetch = _realFetch;

/** @param fn - replacement for the real `safeFetch` (test seam) */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** Server reasons are untrusted text: strip markup, bound length. */
function sanitizeReason(text: string,): string | undefined {
  const clean = text.replace(/<[^>]*>/g, "",).trim().slice(0, 200,);
  return clean || undefined;
}

/** @param error - failed fetch, whose body is present only when opted in */
function serverReason(error: Error,): string | undefined {
  const body: unknown = Reflect.get(error, "body",);
  if (typeof body === "string" && body) { return sanitizeReason(body,); }
  return sanitizeReason(error.message,);
}

/** @param status - HTTP status, when the server answered */
function failure<T,>(status: number | undefined, reason?: string,): PlanningIvssResult<T> {
  return { ok: false, error: reason ?? (status ? `request failed (${status})` : "request failed"), status, };
}

/** One authenticated GET under /api/v1; unwraps a `{ data }` envelope. */
async function call<T,>(path: string, sessionToken: string | undefined,): Promise<PlanningIvssResult<T>> {
  try {
    const result = await _fetch<unknown>(`${API_BASE}/api/v1${path}`, {
      method: "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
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
function rows(data: unknown, key: string,): PlanningIvssRow[] {
  if (Array.isArray(data,)) { return data as PlanningIvssRow[]; }
  if (data !== null && typeof data === "object" && key in data) {
    const value: unknown = Reflect.get(data, key,);
    if (Array.isArray(value,)) { return value as PlanningIvssRow[]; }
  }

  return [];
}

/** List call whose payload may nest rows under `key` or be a bare array. */
async function listRows(
  path: string,
  sessionToken: string | undefined,
  key: string,
): Promise<PlanningIvssResult<PlanningIvssRow[]>> {
  const result = await call<unknown>(path, sessionToken,);
  return result.ok ? { ok: true, data: rows(result.data, key,), } : result;
}

/** GET /plans — the caller's plan items. @param sessionToken - bearer token */
export function listPlans(sessionToken?: string,): Promise<PlanningIvssResult<PlanningIvssRow[]>> {
  return listRows("/plans", sessionToken, "plans",);
}

/** GET /plans/:id. @param options - plan id + token */
export function getPlan(options: { id: string; sessionToken?: string },): Promise<PlanningIvssResult<PlanningIvssRow>> {
  return call(`/plans/${encodeURIComponent(options.id,)}`, options.sessionToken,);
}

/** GET /plans/:id/links. @param options - plan id + token */
export function listPlanLinks(
  options: { id: string; sessionToken?: string },
): Promise<PlanningIvssResult<PlanningIvssRow[]>> {
  return listRows(`/plans/${encodeURIComponent(options.id,)}/links`, options.sessionToken, "links",);
}

/** GET /ivss/scenarios — the caller's IVSS scenarios. @param sessionToken - bearer token */
export function listScenarios(sessionToken?: string,): Promise<PlanningIvssResult<PlanningIvssRow[]>> {
  return listRows("/ivss/scenarios", sessionToken, "scenarios",);
}

/** GET /ivss/scenarios/:id — full scenario tree. @param options - scenario id + token */
export function getScenario(
  options: { id: string; sessionToken?: string },
): Promise<PlanningIvssResult<PlanningIvssRow>> {
  return call(`/ivss/scenarios/${encodeURIComponent(options.id,)}`, options.sessionToken,);
}

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI admin dashboard HTTP layer — read-only overview plus one explicit write:
 * a confirmed cron job run. No effective-config/export route (those resolve
 * secrets) and no other mutation or danger-zone route is reachable here.
 * A 403 becomes a plain "admin only" line everywhere.
 */

import { safeFetch as _realFetch, } from "../utils";

import { API_BASE, } from "./chat";

/** Shown verbatim when the session lacks `admin.system`. */
export const ADMIN_ONLY = "admin only — this surface needs the admin.system permission";

/** @param T - payload type */
export type AdminResult<T,> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number };

/** GET /admin/stats (counts + today's deltas). */
export interface AdminStats {
  users: number;
  chats: number;
  messages: number;
  characters: number;
  assets: number;
  worlds: number;
  deltas?: Record<string, number>;
}

/** GET /api/health (unversioned). */
export interface HealthView {
  status: string;
  uptime: number;
  timestamp?: string;
  providers?: { name: string; status: string }[];
}

/** GET /admin/watchdog/events tail (decision kind + timestamp only). */
export interface WatchdogView {
  state: string | null;
  events: { at_ms: number; decision_kind: string }[];
}

/** One row of GET /admin/cron/jobs. `lastError` is deliberately not rendered. */
export interface CronJobView {
  name: string;
  schedule: string;
  enabled: boolean;
  runCount: number;
}

/** GET /admin/telemetry/aux in aggregate-only mode (no event payloads). */
export interface AuxView {
  total: number;
  aggregates: {
    task: string;
    totalCalls: number;
    failureCount: number;
    avgLatencyMs: number;
  }[];
}
/**
 * Redacted one-row projection of GET /nsfw/moderation/flags: no reporter
 * identity, description, or contextual ids — the reporter is an HMAC hash.
 */
export interface ModerationFlagView {
  id: string;
  contentType: string;
  flagReason: string;
  status: string;
  resolution: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  reporterHash: string;
  createdAt: string;
}

/** GET /nsfw/moderation/flags in pending-first order. */
export interface ModerationFlagsView {
  flags: ModerationFlagView[];
  total: number;
}

let _fetch = _realFetch;

/** @param fn - replacement for the real `safeFetch` (test seam) */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** @param result - raw safeFetch failure */
function failure<T,>(result: { status?: number; error?: Error },): AdminResult<T> {
  if (result.status === 403) { return { ok: false, error: ADMIN_ONLY, status: 403, }; }
  return {
    ok: false,
    error: result.status !== undefined ? `HTTP ${result.status}` : "request failed",
    status: result.status,
  };
}

interface CallOptions {
  method?: string;
  versioned?: boolean;
}

/** One authenticated request; `versioned: false` is only for /api/health. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  options: CallOptions = {},
): Promise<AdminResult<T>> {
  const url = options.versioned === false ? `${API_BASE}${path}` : `${API_BASE}/api/v1${path}`;
  try {
    const result = await _fetch<T>(url, {
      method: options.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      handle401: false,
    },);

    return result.ok ? { ok: true, data: result.data, } : failure(result,);
  } catch {
    return { ok: false, error: "request failed", };
  }
}

/** @param sessionToken - admin bearer token */
export function loadAdminStats(sessionToken: string | undefined,): Promise<AdminResult<AdminStats>> {
  return call<AdminStats>("/admin/stats", sessionToken,);
}

/** @param sessionToken - bearer token (health itself is public) */
export function loadHealth(sessionToken: string | undefined,): Promise<AdminResult<HealthView>> {
  return call<HealthView>("/api/health", sessionToken, { versioned: false, },);
}

/**
 * @param sessionToken - admin bearer token
 * @param limit - tail length, bounded by the server
 */
export function loadWatchdogEvents(
  sessionToken: string | undefined,
  limit = 5,
): Promise<AdminResult<WatchdogView>> {
  return call<WatchdogView>(`/admin/watchdog/events?limit=${limit}`, sessionToken,);
}

/** @param sessionToken - admin bearer token */
export function loadCronJobs(sessionToken: string | undefined,): Promise<AdminResult<CronJobView[]>> {
  return call<CronJobView[]>("/admin/cron/jobs", sessionToken,);
}

/**
 * Pending-first tail of the moderation flag queue (redacted views only);
 * the server defaults `status=pending` and caps `limit` at 100.
 * @param sessionToken - moderator/admin bearer token
 */
export function loadModerationFlags(
  sessionToken: string | undefined,
): Promise<AdminResult<ModerationFlagsView>> {
  return call<ModerationFlagsView>("/nsfw/moderation/flags?limit=5", sessionToken,);
}

/**
 * Aggregate-only: the raw event rows carry user/chat hashes and error labels.
 * @param sessionToken - admin bearer token
 */
export function loadTelemetryAux(sessionToken: string | undefined,): Promise<AdminResult<AuxView>> {
  return call<AuxView>("/admin/telemetry/aux?aggregate_only=true", sessionToken,);
}

/** Manually trigger one named cron job (the overlay gates this on y-confirm). */
export function runCronJob(
  sessionToken: string | undefined,
  name: string,
): Promise<AdminResult<{ name: string; result: unknown }>> {
  return call<{ name: string; result: unknown }>(
    `/admin/cron/jobs/${encodeURIComponent(name,)}/run`,
    sessionToken,
    { method: "POST", },
  );
}

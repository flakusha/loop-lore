// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 355
// Single TUI admin-status HTTP client surface; all status reads share one Result/fetch seam.

/**
 * TUI admin dashboard HTTP layer — read-only overview plus explicit,
 * caller-confirmed writes (cron run, integrity recover, db backup create,
 * owner-sweep dry-run preview) and API-only helpers for the remaining admin
 * CRUD/token routes. No effective-config/export route (those resolve
 * secrets) is reachable here; failures never render the response body.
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
  body?: unknown;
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
      body: options.body,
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

/** One row of GET /admin/users (list/detail projection). */
export interface AdminUserView {
  id: string;
  username?: string;
  displayName?: string;
  role?: string;
  status?: string;
}

/** One row of GET /admin/worlds (list/detail projection). */
export interface AdminWorldView {
  id: string;
  name?: string;
}

/** One row of GET /admin/chats (list/detail projection). */
export interface AdminChatView {
  id: string;
  title?: string;
  type?: string;
  status?: string;
  is_pinned?: string;
}

/** PATCH /admin/chats/:id body (pin is the `is_pinned` field). */
export interface AdminChatPatch {
  status?: string;
  is_pinned?: "pinned" | "unpinned" | "archived";
  world_id?: string | null;
}

/** One row of GET /admin/audit. Render event/module only, never meta. */
export interface AdminAuditView {
  id: string | number;
  event?: string;
  module?: string;
  event_type?: string;
  [key: string]: unknown;
}

/** GET /admin/integrity/status payload (loose: counts and state flags). */
export interface IntegrityView {
  status?: string;
  state?: string;
  [key: string]: unknown;
}

/** One row of GET /admin/db/backup. */
export interface DbBackupView {
  name?: string;
  size?: number;
  createdAt?: string;
  [key: string]: unknown;
}

/** One row of GET /admin/integration-tokens (hash material never leaves). */
export interface IntegrationTokenView {
  id: string;
  name: string;
  scopes?: string;
  revokedAt?: string | null;
}

/** POST /admin/integration-tokens result: the raw token is returned once. */
export interface IntegrationTokenCreated extends IntegrationTokenView {
  token: string;
}

/** One row of GET /admin/user-worktree-grants/:userId. */
export interface WorktreeGrantView {
  id?: string;
  userId?: string;
  worktreeRef?: string;
  expiresAt?: string | null;
}

/** POST /admin/instances/sweep-owner dry-run preview (counts only). */
export interface OwnerSweepPreview {
  dryRun?: boolean;
  targetSlug?: string;
  counts?: Record<string, number>;
  [key: string]: unknown;
}

/** @param sessionToken - admin bearer token
 * @param query - optional free-text filter */
export function loadAdminUsers(
  sessionToken: string | undefined,
  query?: string,
): Promise<AdminResult<AdminUserView[]>> {
  const suffix = query ? `?q=${encodeURIComponent(query,)}` : "";
  return call<AdminUserView[]>(`/admin/users${suffix}`, sessionToken,);
}

/** @param sessionToken - admin bearer token
 * @param id - user id */
export function loadAdminUser(
  sessionToken: string | undefined,
  id: string,
): Promise<AdminResult<AdminUserView>> {
  return call<AdminUserView>(`/admin/users/${encodeURIComponent(id,)}`, sessionToken,);
}

/** PATCH /admin/users/:id/role. @param sessionToken - admin bearer token
 * @param id - user id
 * @param role - new role name */
export function updateAdminUserRole(
  sessionToken: string | undefined,
  id: string,
  role: string,
): Promise<AdminResult<unknown>> {
  return call<unknown>(`/admin/users/${encodeURIComponent(id,)}/role`, sessionToken, {
    method: "PATCH",
    body: { role, },
  },);
}

/** DELETE /admin/users/:id (204). @param sessionToken - admin bearer token
 * @param id - user id */
export function deleteAdminUser(
  sessionToken: string | undefined,
  id: string,
): Promise<AdminResult<undefined>> {
  return call<undefined>(`/admin/users/${encodeURIComponent(id,)}`, sessionToken, { method: "DELETE", },);
}

/** @param sessionToken - admin bearer token
 * @param query - optional free-text filter */
export function loadAdminWorlds(
  sessionToken: string | undefined,
  query?: string,
): Promise<AdminResult<AdminWorldView[]>> {
  const suffix = query ? `?q=${encodeURIComponent(query,)}` : "";
  return call<AdminWorldView[]>(`/admin/worlds${suffix}`, sessionToken,);
}

/** @param sessionToken - admin bearer token
 * @param id - world id */
export function loadAdminWorld(
  sessionToken: string | undefined,
  id: string,
): Promise<AdminResult<AdminWorldView>> {
  return call<AdminWorldView>(`/admin/worlds/${encodeURIComponent(id,)}`, sessionToken,);
}

/** DELETE /admin/worlds/:id (204). @param sessionToken - admin bearer token
 * @param id - world id */
export function deleteAdminWorld(
  sessionToken: string | undefined,
  id: string,
): Promise<AdminResult<undefined>> {
  return call<undefined>(`/admin/worlds/${encodeURIComponent(id,)}`, sessionToken, { method: "DELETE", },);
}

/** POST /admin/worlds/batch/delete. @param sessionToken - admin bearer token
 * @param ids - world ids (1-100) */
export function batchDeleteAdminWorlds(
  sessionToken: string | undefined,
  ids: string[],
): Promise<AdminResult<{ ok: boolean; succeeded: string[]; failed: { id: string; reason: string }[] }>> {
  return call<{ ok: boolean; succeeded: string[]; failed: { id: string; reason: string }[] }>(
    "/admin/worlds/batch/delete",
    sessionToken,
    { method: "POST", body: { ids, }, },
  );
}

/** @param sessionToken - admin bearer token
 * @param query - optional free-text filter */
export function loadAdminChats(
  sessionToken: string | undefined,
  query?: string,
): Promise<AdminResult<AdminChatView[]>> {
  const suffix = query ? `?q=${encodeURIComponent(query,)}` : "";
  return call<AdminChatView[]>(`/admin/chats${suffix}`, sessionToken,);
}

/** @param sessionToken - admin bearer token
 * @param id - chat id */
export function loadAdminChat(
  sessionToken: string | undefined,
  id: string,
): Promise<AdminResult<AdminChatView>> {
  return call<AdminChatView>(`/admin/chats/${encodeURIComponent(id,)}`, sessionToken,);
}

/** PATCH /admin/chats/:id. @param sessionToken - admin bearer token
 * @param id - chat id
 * @param patch - status/pin/world fields */
export function updateAdminChat(
  sessionToken: string | undefined,
  id: string,
  patch: AdminChatPatch,
): Promise<AdminResult<unknown>> {
  return call<unknown>(`/admin/chats/${encodeURIComponent(id,)}`, sessionToken, { method: "PATCH", body: patch, },);
}

/** Pin or unpin one chat via PATCH. @param sessionToken - admin bearer token
 * @param id - chat id
 * @param pinned - true to pin, false to unpin */
export function pinAdminChat(
  sessionToken: string | undefined,
  id: string,
  pinned: boolean,
): Promise<AdminResult<unknown>> {
  return updateAdminChat(sessionToken, id, { is_pinned: pinned ? "pinned" : "unpinned", },);
}

/** DELETE /admin/chats/:id (204). @param sessionToken - admin bearer token
 * @param id - chat id */
export function deleteAdminChat(
  sessionToken: string | undefined,
  id: string,
): Promise<AdminResult<undefined>> {
  return call<undefined>(`/admin/chats/${encodeURIComponent(id,)}`, sessionToken, { method: "DELETE", },);
}

/** @param sessionToken - admin bearer token
 * @param query - optional free-text filter */
export function loadAdminAudit(
  sessionToken: string | undefined,
  query?: string,
): Promise<AdminResult<AdminAuditView[]>> {
  const suffix = query ? `?q=${encodeURIComponent(query,)}` : "";
  return call<AdminAuditView[]>(`/admin/audit${suffix}`, sessionToken,);
}

/** @param sessionToken - admin bearer token
 * @param id - audit row id */
export function loadAdminAuditEntry(
  sessionToken: string | undefined,
  id: string,
): Promise<AdminResult<AdminAuditView>> {
  return call<AdminAuditView>(`/admin/audit/${encodeURIComponent(id,)}`, sessionToken,);
}

/** @param sessionToken - admin bearer token */
export function loadIntegrityStatus(sessionToken: string | undefined,): Promise<AdminResult<IntegrityView>> {
  return call<IntegrityView>("/admin/integrity/status", sessionToken,);
}

/** POST /admin/integrity/recover (overlay gates this on y-confirm). @param sessionToken - admin bearer token */
export function recoverIntegrity(sessionToken: string | undefined,): Promise<AdminResult<IntegrityView>> {
  return call<IntegrityView>("/admin/integrity/recover", sessionToken, { method: "POST", },);
}

/** @param sessionToken - admin bearer token */
export function loadDbBackups(sessionToken: string | undefined,): Promise<AdminResult<DbBackupView[]>> {
  return call<DbBackupView[]>("/admin/db/backup", sessionToken,);
}

/** POST /admin/db/backup (overlay gates this on y-confirm). @param sessionToken - admin bearer token */
export function createDbBackup(sessionToken: string | undefined,): Promise<AdminResult<DbBackupView>> {
  return call<DbBackupView>("/admin/db/backup", sessionToken, { method: "POST", },);
}

/** @param sessionToken - admin bearer token */
export function loadIntegrationTokens(sessionToken: string | undefined,): Promise<AdminResult<IntegrationTokenView[]>> {
  return call<IntegrationTokenView[]>("/admin/integration-tokens", sessionToken,);
}

/** Mint one integration token; the raw token in the result is shown once by the caller, never stored here. @param sessionToken - admin bearer token
 * @param input - name, scope and optional expiry */
export function createIntegrationToken(
  sessionToken: string | undefined,
  input: { name: string; scopes: "read" | "chat-write"; expiresAt?: string },
): Promise<AdminResult<IntegrationTokenCreated>> {
  return call<IntegrationTokenCreated>("/admin/integration-tokens", sessionToken, { method: "POST", body: input, },);
}

/** DELETE /admin/integration-tokens/:id (204). @param sessionToken - admin bearer token
 * @param id - token id */
export function revokeIntegrationToken(
  sessionToken: string | undefined,
  id: string,
): Promise<AdminResult<undefined>> {
  return call<undefined>(`/admin/integration-tokens/${encodeURIComponent(id,)}`, sessionToken, { method: "DELETE", },);
}

/** DELETE /admin/agent-tokens/:id (204). No list endpoint exists; mint stays API-only this wave. @param sessionToken - admin bearer token
 * @param id - agent token id */
export function revokeAgentToken(
  sessionToken: string | undefined,
  id: string,
): Promise<AdminResult<undefined>> {
  return call<undefined>(`/admin/agent-tokens/${encodeURIComponent(id,)}`, sessionToken, { method: "DELETE", },);
}

/** @param sessionToken - admin bearer token
 * @param userId - grant owner */
export function loadUserWorktreeGrants(
  sessionToken: string | undefined,
  userId: string,
): Promise<AdminResult<WorktreeGrantView[]>> {
  return call<WorktreeGrantView[]>(`/admin/user-worktree-grants/${encodeURIComponent(userId,)}`, sessionToken,);
}

/** POST /admin/user-worktree-grants. @param sessionToken - admin bearer token
 * @param input - user, worktree ref and optional expiry */
export function createUserWorktreeGrant(
  sessionToken: string | undefined,
  input: { userId: string; worktreeRef: string; expiresAt?: string },
): Promise<AdminResult<WorktreeGrantView>> {
  return call<WorktreeGrantView>("/admin/user-worktree-grants", sessionToken, { method: "POST", body: input, },);
}

/** DELETE /admin/user-worktree-grants/:userId/:worktreeRef (204). @param sessionToken - admin bearer token
 * @param userId - grant owner
 * @param worktreeRef - bare worktree ref */
export function revokeUserWorktreeGrant(
  sessionToken: string | undefined,
  userId: string,
  worktreeRef: string,
): Promise<AdminResult<undefined>> {
  return call<undefined>(
    `/admin/user-worktree-grants/${encodeURIComponent(userId,)}/${encodeURIComponent(worktreeRef,)}`,
    sessionToken,
    { method: "DELETE", },
  );
}

/** POST /admin/instances/sweep-owner with dryRun pinned true; apply stays out of this wave. @param sessionToken - admin bearer token
 * @param ownerSlug - retired instance slug to preview */
export function previewOwnerSweep(
  sessionToken: string | undefined,
  ownerSlug: string,
): Promise<AdminResult<OwnerSweepPreview>> {
  return call<OwnerSweepPreview>(
    "/admin/instances/sweep-owner",
    sessionToken,
    { method: "POST", body: { ownerSlug, dryRun: true, }, },
  );
}

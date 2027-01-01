// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Quota-state read + admin override for the settings quota gauge
// (epic-resource-provision quota UI slice).
//
// GET state serves the per-resource gauge: ceiling from the resource record's
// `quota` JSON envelope, used from `resource_quota_counters`. POST override
// resets a resource's window counters — admin-only, mirroring the
// `admin.settings` gate on the admin-template surface.
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { getLogger, } from "../../logger";
import { backupExistsForOwner, deleteBackupForOwner, } from "../../resource/backup-records";
import { restoreBackupForOwner, } from "../../resource/backup-restore";
import { hashContent, } from "../../resource/external-storage";
import { HttpStatus, jsonError, jsonResponse, requireUserId, } from "../../routes/http-utils";
import { can, } from "../../users/permissions";
import { safeJsonParse, } from "../../utils";
import { invalidateSharedQuota, parseQuota, QuotaEngine, } from "../quota-engine";

/** One gauge dimension: used vs ceiling (null = unlimited). */
export interface QuotaDimensionState {
  key: string;
  used: number;
  ceiling: number | null;
}

/** Gauge state for one provisioned resource. */
export interface QuotaResourceState {
  id: string;
  provider: string;
  type: string;
  status: string;
  overQuota: boolean;
  dimensions: QuotaDimensionState[];
}

/**
 * GET /api/v1/generation/quota-state
 *
 * Per-resource quota gauge state. Owners see their own resources;
 * `admin.settings` holders see all (and learn they may override).
 * @param database
 * @param userId
 * @param userRole
 * @returns {Promise<Response>}
 */
export async function handleQuotaState(
  database: Kysely<DB>,
  userId?: string,
  userRole?: string | null,
): Promise<Response> {
  const authUserId = requireUserId({ userId, },);
  if (typeof authUserId !== "string") { return authUserId; }

  const isAdmin = can(userRole ?? null, "admin.settings",);
  let query = database
    .selectFrom("resource_records",)
    .select(["id", "owner_id", "type", "provider", "status", "quota",],);

  if (!isAdmin) { query = query.where("owner_id", "=", authUserId,); }
  const rows = await query.execute();

  const ids = rows.map((r,) => r.id);
  const counterById = new Map<string, { requests: number; tokens: number }>();
  if (ids.length > 0) {
    // Roll persisted windows on read (via the engine's DB-backed read path,
    // so the read is authoritative); expired windows surface as zeroed, so
    // the gauge never shows a stale spent window.
    const reader = new QuotaEngine({ db: database, },);
    for (const id of ids) {
      const counter = await reader.readCounter(id,);
      counterById.set(id, { requests: counter.requests, tokens: counter.tokens, },);
    }
  }

  const resources: QuotaResourceState[] = rows.map((row,) => {
    const quota = parseQuota(row.quota, row.id,);
    const used = counterById.get(row.id,) ?? { requests: 0, tokens: 0, };
    const dimensions: QuotaDimensionState[] = [
      {
        key: "requests",
        used: used.requests,
        ceiling: quota.requestsPerMinute > 0 ? quota.requestsPerMinute : null,
      },
      {
        key: "tokens",
        used: used.tokens,
        ceiling: quota.tokensPerMinute !== undefined && quota.tokensPerMinute > 0
          ? quota.tokensPerMinute
          : null,
      },
    ];

    const overQuota = dimensions.some((d,) => d.ceiling !== null && d.used >= d.ceiling);
    return {
      id: row.id,
      provider: row.provider,
      type: row.type,
      status: row.status,
      overQuota,
      dimensions,
    };
  },);

  return jsonResponse({ resources, isAdmin, },);
}

/**
 * POST /api/v1/generation/quota/override
 *
 * Admin-only: reset one resource's window counters (the settings UI's
 * "override" control). Body: `{ resourceId: string }`.
 * @param body
 * @param database
 * @param userId
 * @param userRole
 * @returns {Promise<Response>}
 */
export async function handleQuotaOverride(
  body: unknown,
  database: Kysely<DB>,
  userId?: string,
  userRole?: string | null,
): Promise<Response> {
  const authUserId = requireUserId({ userId, },);
  if (typeof authUserId !== "string") { return authUserId; }
  if (!can(userRole ?? null, "admin.settings",)) {
    return jsonError({ message: "Forbidden", status: HttpStatus.Forbidden, },);
  }

  const resourceId = (body as Record<string, unknown> | null)?.resourceId;
  if (typeof resourceId !== "string" || !resourceId) {
    return jsonError({ message: "resourceId is required", status: HttpStatus.BadRequest, },);
  }

  const existing = await database
    .selectFrom("resource_quota_counters",)
    .select("resource_id",)
    .where("resource_id", "=", resourceId,)
    .executeTakeFirst();

  if (!existing) {
    return jsonError({ message: "quota counter not found", status: HttpStatus.NotFound, },);
  }

  await database.deleteFrom("resource_quota_counters",).where("resource_id", "=", resourceId,).execute();

  invalidateSharedQuota(resourceId,);

  return jsonResponse({ ok: true, resourceId, },);
}

/** One server-side backup entry: keyed per backup so multiple backups of
 * one resource_type/owner (e.g. two chats) never collapse into one row.
 * `resourceId` is parsed out of the stored payload (`{ chatId }`,
 * `{ assetId }`, …) when present; otherwise it falls back to the backup
 * `id` so the dashboard always has a stable per-row key. */
export interface BackupHashEntry {
  id: string;
  resourceType: string;
  resourceId: string;
  serverHash: string;
  serverVersion: number;
  /** Present (and true) only when the stored content_hash no longer matches the payload hash. */
  hashMismatch?: true;
}

/** Best-effort resource id from a stored backup payload: the schedulers
 * persist `{ chatId, messages }`, `{ assetId, contentHash, ...ref }`, or a
 * raw snapshot. Unknown shapes fall back to the backup id. */
export function backupResourceId(payload: string, fallbackId: string,): string {
  const parsed = safeJsonParse<Record<string, unknown> | null>(payload,);
  if (parsed.ok && parsed.value && typeof parsed.value === "object") {
    for (const key of ["chatId", "assetId", "messageId", "worldId", "resourceId", "restoredFrom", "loreId",]) {
      const value = parsed.value[key];
      if (typeof value === "string" && value.length > 0) { return value; }
    }
  }

  return fallbackId;
}

/**
 * GET /api/v1/settings/backups/hashes
 *
 * Server-side hashes for the settings backup dashboard: the caller
 * reconciles its local backup copies against these content hashes.
 * Owners see only their own backups; `admin.settings` holders see all
 * (mirrors the scoping of handleQuotaState).
 *
 * Response shape: `{ hashes: Record<backupId, BackupHashEntry> }` keyed by
 * the server backup `id` (stable across owners/types). The legacy
 * `resource_type:owner_id` key collapsed every owner's same-type backups
 * into the last row — clients key reconcile lookups per backup instead.
 */
export async function handleBackupHashes(
  database: Kysely<DB>,
  userId?: string,
  userRole?: string | null,
): Promise<Response> {
  const authUserId = requireUserId({ userId, },);
  if (typeof authUserId !== "string") { return authUserId; }

  const isAdmin = can(userRole ?? null, "admin.settings",);
  let query = database
    .selectFrom("backup_records",)
    .select(["id", "resource_type", "owner_id", "content_hash", "version", "payload",],);

  if (!isAdmin) { query = query.where("owner_id", "=", authUserId,); }
  const rows = await query.execute();

  const hashes: Record<string, BackupHashEntry> = {};
  for (const row of rows) {
    const storedHash = row.content_hash;
    const payload = row.payload;
    const hasPayload = typeof payload === "string";
    const recomputedHash = hasPayload ? hashContent(payload,) : storedHash;
    const mismatch = hasPayload ? recomputedHash !== storedHash : true;
    const entry: BackupHashEntry = {
      id: row.id,
      resourceType: row.resource_type,
      resourceId: backupResourceId(hasPayload ? payload : "", row.id,),
      serverHash: recomputedHash,
      serverVersion: row.version,
    };

    if (mismatch) { entry.hashMismatch = true; }
    hashes[row.id] = entry;
  }

  return jsonResponse({ hashes, },);
}

/**
 * POST /api/v1/settings/backups/:id/restore
 *
 * User-scoped one-click recovery behind explicit confirmation: verifies the
 * backup belongs to the caller, re-hashes its payload and applies it to the
 * caller's own rows, then records the recovery as a fresh audit row — all in
 * one transaction, so the success body is only sent after everything committed.
 *
 * The id is resolved owner-scoped before anything else, so a foreign id is
 * 404 with the same body as an unknown one; `confirm:true` missing gets 400
 * without touching any row, so the dashboard confirm gate stays meaningful.
 * @param body
 * @param backupId
 * @param database
 * @param userId
 * @param userRole
 * @returns {Promise<Response>}
 */
export async function handleBackupRestore(
  body: unknown,
  backupId: string,
  database: Kysely<DB>,
  userId?: string,
  userRole?: string | null,
): Promise<Response> {
  const authUserId = requireUserId({ userId, },);
  if (typeof authUserId !== "string") { return authUserId; }

  const confirmed = (body as Record<string, unknown> | null)?.confirm === true;
  if (!confirmed) {
    return jsonError({ message: "confirm is required", status: HttpStatus.BadRequest, },);
  }

  if (!(await backupExistsForOwner(database, authUserId, backupId,))) {
    return jsonError({ message: "backup not found", status: HttpStatus.NotFound, },);
  }

  void userRole;
  const result = await restoreBackupForOwner(database, {
    ownerId: authUserId,
    backupId,
    confirmed: true,
  },);

  if (!result.restored) {
    return jsonError({ message: result.reason, status: result.status, },);
  }

  return jsonResponse({
    ok: true,
    restored: true,
    reason: result.reason,
    resourceId: result.resourceId,
    applied: result.applied,
  },);
}

/** Best-effort failure log: the global logger is absent in unit-test scope. */
function logDeleteFailure(backupId: string, error: unknown,): void {
  try {
    getLogger().child({ module: "generation.quota-state", },).error(
      "backup delete failed",
      undefined,
      { backupId, error: error instanceof Error ? error.message : String(error,), },
    );
  } catch { /* logger not initialized */ }
}

/**
 * DELETE /api/v1/settings/backups/:id
 *
 * Owner-scoped delete of one stored backup object. The payload lives in the
 * server `backup_records` row, so deleting the row deletes the object; a
 * failure is surfaced as 500 with the row left in place, never a silent
 * success. The lookup is owner-scoped, so a foreign id answers 404 with the
 * same body as an unknown one.
 * @param backupId
 * @param database
 * @param userId
 * @returns {Promise<Response>}
 */
export async function handleBackupDelete(
  backupId: string,
  database: Kysely<DB>,
  userId?: string,
): Promise<Response> {
  const authUserId = requireUserId({ userId, },);
  if (typeof authUserId !== "string") { return authUserId; }

  try {
    const result = await deleteBackupForOwner(database, authUserId, backupId,);

    if (!result.deleted) {
      return jsonError({ message: result.reason, status: HttpStatus.NotFound, },);
    }

    return jsonResponse({ ok: true, deleted: backupId, },);
  } catch (error) {
    logDeleteFailure(backupId, error,);
    return jsonError({
      message: "Backup delete failed",
      status: HttpStatus.InternalServerError,
    },);
  }
}

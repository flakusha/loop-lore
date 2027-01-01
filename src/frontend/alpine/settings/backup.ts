// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
import { t, } from "../i18n";
import { jsonBody, jsonParseOr, safeJsonStringify, } from "../json";
import { log as rootLog, } from "../logger";
import type { SettingsState, } from "./types";

const log = rootLog.child({ module: "settings-backup", },);

export type BackupResourceType = "chat" | "asset" | "world" | "lore";

export type BackupReconcileStatus = "consistent" | "drifted" | "orphaned" | "stale";

export interface BackupDashboardEntry {
  backupId: string;
  resourceId: string;
  resourceType: BackupResourceType;
  status: BackupReconcileStatus;
  action: string;
  detail: string;
}

export interface BackupLocalRecord {
  resourceId: string;
  resourceType: BackupResourceType;
  contentHash: string;
  version: number;
}

export interface BackupServerState {
  /** Server backup id — the key of the `hashes` map (handleBackupHashes). */
  backupId?: string;
  /** Resource the server copy was taken from, parsed from the stored payload. */
  resourceId?: string;
  serverHash?: string;
  serverVersion?: number;
}

const ACTIONS: Record<BackupReconcileStatus, string> = {
  consistent: "no-op",
  drifted: "restore-from-server or overwrite-server",
  orphaned: "no server copy (local only)",
  stale: "pull (update local)",
};

const PREFS_KEY = "backup-prefs";

/**
 * Classify one local backup against its server counterpart. Mirrors
 * reconcileRecord() in src/resource/reconciliation.ts without the
 * node:crypto import (string comparison only — safe to bundle for browsers).
 */
export function classifyBackupStatus(
  local: Pick<BackupLocalRecord, "contentHash" | "version">,
  server: BackupServerState,
): BackupReconcileStatus {
  if (server.serverHash === undefined && server.serverVersion === undefined) { return "orphaned"; }
  if (server.serverVersion !== undefined && local.version < server.serverVersion) { return "stale"; }
  if (server.serverHash !== undefined && local.contentHash !== server.serverHash) { return "drifted"; }
  return "consistent";
}

function indexByResourceId(
  serverByBackupId: Record<string, BackupServerState>,
): Map<string, BackupServerState[]> {
  const byResourceId = new Map<string, BackupServerState[]>();
  for (const [backupId, entry,] of Object.entries(serverByBackupId,)) {
    if (entry.resourceId === undefined) { continue; }
    const copies = byResourceId.get(entry.resourceId,) ?? [];
    copies.push({ ...entry, backupId: entry.backupId ?? backupId, },);
    byResourceId.set(entry.resourceId, copies,);
  }

  return byResourceId;
}

function matchingOrNewestCopy(
  copies: BackupServerState[] | undefined,
  contentHash: string,
): BackupServerState | undefined {
  if (copies === undefined) { return undefined; }
  let newest: BackupServerState | undefined;
  for (const copy of copies) {
    if (copy.serverHash === contentHash) { return copy; }
    if (newest === undefined || (copy.serverVersion ?? 0) > (newest.serverVersion ?? 0)) { newest = copy; }
  }

  return newest;
}

/**
 * Build the per-item dashboard report from local records + server hashes.
 * The server map is keyed by server backup id and each entry names its
 * resourceId (handleBackupHashes), so a local record that carries a server
 * backup id matches by key and one that does not correlates through the
 * entry's resourceId. The report names the matched server backup so
 * recoverBackup() targets an existing server copy.
 */
export function reconcileBackups(
  locals: (BackupLocalRecord & { backupId?: string })[],
  serverByBackupId: Record<string, BackupServerState>,
): BackupDashboardEntry[] {
  const byResourceId = indexByResourceId(serverByBackupId,);
  return locals.map((local,) => {
    const keyed = local.backupId !== undefined ? serverByBackupId[local.backupId] : undefined;
    const server = keyed ?? matchingOrNewestCopy(byResourceId.get(local.resourceId,), local.contentHash,);
    const status = classifyBackupStatus(local, server ?? {},);
    const serverHash = (server?.serverHash ?? "none").slice(0, 12,);
    const backupId = local.backupId !== undefined && keyed !== undefined
      ? local.backupId
      : (server?.backupId ?? local.backupId ?? local.resourceId);

    return {
      backupId,
      resourceId: local.resourceId,
      resourceType: local.resourceType,
      status,
      action: ACTIONS[status],
      detail: status === "consistent"
        ? `local hash matches server hash ${local.contentHash.slice(0, 12,)}…`
        : `local ${local.contentHash.slice(0, 12,)}… vs server ${serverHash}…`,
    };
  },);
}

/**
 * Settings browser-backup submodule: opt-in toggle, per-type selectors,
 * reconciliation dashboard state, one-click recovery behind explicit
 * confirm(). Persists via the existing persistSettings() merge path
 * (PATCH /api/v1/users/me/settings) plus a localStorage mirror read
 * back when the tab opens — no new route.
 * @returns {Partial<SettingsState> & ThisType<SettingsState>}
 */
export function backup(): Partial<SettingsState> & ThisType<SettingsState> {
  return {
    /**
     * Load persisted prefs (server merge wins, localStorage fallback).
     * @returns {Promise<void>}
     */
    async loadBackupPrefs() {
      try {
        const raw = localStorage.getItem(PREFS_KEY,);
        if (raw) {
          const prefs = jsonParseOr<{ enabled?: boolean; types?: Record<string, boolean> }>(raw, {},);
          if (typeof prefs.enabled === "boolean") { this.backupEnabled = prefs.enabled; }
          if (prefs.types) {
            for (const t of ["chat", "asset", "world", "lore",] as BackupResourceType[]) {
              if (typeof prefs.types[t] === "boolean") { this.backupTypes[t] = prefs.types[t]; }
            }
          }
        }

        const res = await apiFetch("/api/v1/settings", { headers: { Accept: "application/json", }, },);
        if (res.ok) {
          const settings = await safeResponseJson(res,) as {
            backupEnabled?: boolean;
            backupTypes?: Record<string, boolean>;
          };

          if (settings === null) { throw new Error("Malformed JSON response",); }
          if (typeof settings.backupEnabled === "boolean") { this.backupEnabled = settings.backupEnabled; }
          if (settings.backupTypes) {
            for (const t of ["chat", "asset", "world", "lore",] as BackupResourceType[]) {
              if (typeof settings.backupTypes[t] === "boolean") { this.backupTypes[t] = settings.backupTypes[t]; }
            }
          }
        }
      } catch (error) {
        log.warn("loadBackupPrefs failed", { error: String(error,), },);
      }
    },

    /**
     * Flip the opt-in toggle and persist.
     * @param enabled
     * @returns {Promise<void>}
     */
    async toggleBackup(enabled: boolean,): Promise<void> {
      this.backupEnabled = enabled;
      await this.saveBackupPrefs();
    },

    /**
     * Flip one per-type selector and persist.
     * @param type
     * @returns {Promise<void>}
     */
    async toggleBackupType(type: BackupResourceType,): Promise<void> {
      this.backupTypes[type] = !this.backupTypes[type];
      await this.saveBackupPrefs();
    },

    /**
     * Persist prefs through the existing settings merge + localStorage mirror.
     * @returns {Promise<void>}
     */
    async saveBackupPrefs(): Promise<void> {
      try {
        const mirror = safeJsonStringify({ enabled: this.backupEnabled, types: this.backupTypes, },);
        if (mirror.ok) { localStorage.setItem(PREFS_KEY, mirror.value,); }
      } catch (error) {
        log.warn("saveBackupPrefs local mirror failed", { error: String(error,), },);
      }

      await this.persistSettings({ backupEnabled: this.backupEnabled, backupTypes: { ...this.backupTypes, }, },);
    },

    /**
     * Refresh the dashboard: fetch server hashes, reconcile each local
     * record. Non-ok responses fail safe (report keeps its last state).
     * @param locals local backup records to reconcile
     * @returns {Promise<void>}
     */
    async refreshBackupDashboard(locals: BackupLocalRecord[],): Promise<void> {
      try {
        const res = await apiFetch("/api/v1/settings/backups/hashes", { headers: { Accept: "application/json", }, },);
        if (!res.ok) {
          if (res.status === 404) {
            this.backupReport = [];
            this.backupNotice = "backupUnavailable";
          }

          return;
        }

        const data = await safeResponseJson(res,) as { hashes?: Record<string, BackupServerState> };
        if (data === null) { throw new Error("Malformed JSON response",); }
        this.backupReport = reconcileBackups(locals, data.hashes ?? {},);
        this.backupNotice = this.backupReport.some((e,) => e.status !== "consistent")
          ? "backupDrift"
          : "";
      } catch (error) {
        log.warn("refreshBackupDashboard failed", { error: String(error,), },);
      }
    },

    /**
     * One-click recovery: refuses without explicit user confirmation, then
     * posts to the user-scoped restore endpoint, which verifies ownership and
     * integrity and applies the payload server-side in one transaction. Only a
     * body that says `restored: true` counts; the server sends it after the commit.
     * @param backupId server backup id (threaded through BackupDashboardEntry.backupId)
     * @returns {Promise<void>}
     */
    async recoverBackup(backupId: string,): Promise<void> {
      if (!confirm(t("settings.confirmRestoreBackup",),)) {
        this.backupNotice = "backupConfirmRequired";
        return;
      }

      try {
        const res = await apiFetch(`/api/v1/settings/backups/${backupId}/restore`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: jsonBody({ confirm: true, },),
        },);

        if (!res.ok) {
          this.backupNotice = "backupRecoverFailed";
          return;
        }

        const data = await safeResponseJson(res,) as { restored?: unknown } | null;
        this.backupNotice = data?.restored === true ? "backupRestored" : "backupRecoverFailed";
      } catch (error) {
        log.warn("recoverBackup failed", { error: String(error,), },);
        this.backupNotice = "backupRecoverFailed";
      }
    },
  };
}

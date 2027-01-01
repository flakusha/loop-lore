// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Memory panel — audit tab state and actions (FEAT-075).
 *
 * Loaded lazily when the audit tab opens; supports cursor pagination and
 * per-action filtering against GET /api/v1/actors/:actorId/memories/audit.
 */
import { safeResponseJson, } from "../../../utils";
import type { AuditAction, AuditEntry, ChatState, } from "../types";
import {
  AUDIT_ACTIONS,
  auditActionIcon,
  auditActionLabel,
  type AuditApiRow,
  auditDetailsExpandable,
  auditEntriesForFilter,
  formatAuditDetails,
  toAuditEntry,
} from "./transform";

/** Audit-tab slice merged into the memory panel component. */
export const memoryPanelAudit: Partial<ChatState> & ThisType<ChatState> = {
  /** Known audit action filter chips. */
  auditActions: AUDIT_ACTIONS,

  /** Audit entries after the current action filter is applied. */
  /**
   * @returns {AuditEntry[]}
   */
  getFilteredAudit() {
    return auditEntriesForFilter(this.memoryPanel.auditEntries, this.memoryPanel.auditActionFilter,);
  },

  /**
   * Build the audit endpoint URL for the active chat's character actor.
   * Returns null when no actor can be resolved (panel hidden).
   * @param cursor - pagination cursor (omit for first page)
   * @param action - action filter (omit for unfiltered)
   */
  _auditUrl(cursor: string | null, action: AuditAction | null,): string | null {
    const actorId = this._getCharacterActorId();
    if (!actorId) { return null; }
    const params = new URLSearchParams();
    if (cursor) { params.set("cursor", cursor,); }
    if (action) { params.set("action", action,); }
    params.set("limit", "25",);
    const qs = params.toString();
    return `/api/v1/actors/${actorId}/memories/audit${qs ? `?${qs}` : ""}`;
  },

  /**
   * Load (or reload) the audit log, replacing any existing entries. Called
   * when the audit tab opens or the action filter changes.
   * @param action - optional action filter override
   */
  async loadAudit(action?: AuditAction | null,) {
    const filter = action === undefined ? this.memoryPanel.auditActionFilter : action;
    const actorId = this._getCharacterActorId();
    if (action !== undefined) { this.memoryPanel.auditActionFilter = action; }
    this.memoryPanel.auditLoading = true;
    this.memoryPanel.auditError = null;
    try {
      const url = this._auditUrl(null, filter,);
      if (!url) {
        this.memoryPanel.auditEntries = [];
        this.memoryPanel.auditCursor = null;
        this.memoryPanel.auditHasMore = false;
        return;
      }

      const res = await globalThis.apiFetch(url,);
      if (this._getCharacterActorId() !== actorId) { return; }
      if (!res.ok) { throw new Error(`audit fetch failed: ${res.status}`,); }
      const page = (await safeResponseJson(res,)) as { entries: AuditApiRow[]; nextCursor?: string | null };
      if (this._getCharacterActorId() !== actorId) { return; }
      if (page === null) { throw new Error("Malformed JSON response",); }
      this.memoryPanel.auditEntries = page.entries.map((r,) => toAuditEntry(r,));
      this.memoryPanel.auditCursor = page.nextCursor ?? null;
      this.memoryPanel.auditHasMore = !!page.nextCursor;
    } catch (err) {
      if (this._getCharacterActorId() !== actorId) { return; }
      this.memoryPanel.auditError = err instanceof Error ? err.message : String(err,);
      this.memoryPanel.auditEntries = [];
      this.memoryPanel.auditCursor = null;
      this.memoryPanel.auditHasMore = false;
    } finally {
      if (this._getCharacterActorId() === actorId) { this.memoryPanel.auditLoading = false; }
    }
  },

  /** Append the next page of audit entries to the current list. */
  /**
   * @throws {Error}
   * @returns {Promise<void>}
   */
  async loadMoreAudit() {
    if (!this.memoryPanel.auditHasMore || this.memoryPanel.auditLoading) { return; }
    const actorId = this._getCharacterActorId();
    this.memoryPanel.auditLoading = true;
    this.memoryPanel.auditError = null;
    try {
      const url = this._auditUrl(this.memoryPanel.auditCursor, this.memoryPanel.auditActionFilter,);
      if (!url) { return; }
      const res = await globalThis.apiFetch(url,);
      if (this._getCharacterActorId() !== actorId) { return; }
      if (!res.ok) { throw new Error(`audit fetch failed: ${res.status}`,); }
      const page = (await safeResponseJson(res,)) as { entries: AuditApiRow[]; nextCursor?: string | null };
      if (this._getCharacterActorId() !== actorId) { return; }
      if (page === null) { throw new Error("Malformed JSON response",); }
      this.memoryPanel.auditEntries = [
        ...this.memoryPanel.auditEntries,
        ...page.entries.map((r,) => toAuditEntry(r,)),
      ];

      this.memoryPanel.auditCursor = page.nextCursor ?? null;
      this.memoryPanel.auditHasMore = !!page.nextCursor;
    } catch (err) {
      if (this._getCharacterActorId() !== actorId) { return; }
      this.memoryPanel.auditError = err instanceof Error ? err.message : String(err,);
    } finally {
      if (this._getCharacterActorId() === actorId) { this.memoryPanel.auditLoading = false; }
    }
  },

  /**
   * Set the action filter and reload the first page.
   * @param action - action to filter by, or null to clear
   */
  async setAuditActionFilter(action: AuditAction | null,) {
    if (this.memoryPanel.auditActionFilter === action) { return; }
    await this.loadAudit(action,);
  },

  /** Resolve the icon/emoji for an audit action badge. */
  /**
   * @param {AuditAction} action
   * @returns {string}
   */
  _auditActionIcon(action: AuditAction,): string {
    return auditActionIcon(action,);
  },

  /** Resolve the human-readable label for an audit action badge. */
  /**
   * @param {AuditAction} action
   * @returns {string}
   */
  _auditActionLabel(action: AuditAction,): string {
    return auditActionLabel(action,);
  },

  /**
   * True when the entry's details block is expanded.
   * @param id - audit entry id
   */
  isAuditExpanded(id: string,): boolean {
    return this.memoryPanel.auditExpandedIds.includes(id,);
  },

  /**
   * Toggle the expanded/collapsed state of an entry's details block.
   * @param id - audit entry id
   */
  toggleAuditExpanded(id: string,): void {
    const ids = this.memoryPanel.auditExpandedIds;
    const i = ids.indexOf(id,);
    if (i === -1) {
      ids.push(id,);
    } else {
      ids.splice(i, 1,);
    }
  },

  /**
   * True when the entry has details worth expanding.
   * @param entry
   */
  _auditDetailsExpandable(entry: AuditEntry,): boolean {
    return auditDetailsExpandable(entry,);
  },

  /**
   * Formatted (pretty-printed) details JSON for the expanded block.
   * @param entry
   */
  _formatAuditDetails(entry: AuditEntry,): string {
    return formatAuditDetails(entry.details,);
  },
};

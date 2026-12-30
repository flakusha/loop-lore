// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { AdminAuditRow, AdminPaginatedEnvelope, } from "../../validation/schemas/responses";
import { getThrownErrorMessage, } from "../fe-fetch";
import { t, } from "./i18n";
import { log as rootLog, } from "./logger";
import { parseOr, } from "./validation";

const log = rootLog.child({ module: "admin-audit", },);

type AuditEntry = AdminAuditRow;

const EMPTY_ADMIN_AUDIT = { data: [], total: 0, page: 1, pageSize: 50, };
const AUDIT_DETAIL_FALLBACK: AuditEntry = {
  id: "",
  level: 0,
  message: "",
  module: null,
  event_type: null,
  entity_type: null,
  entity_id: null,
  user_id: null,
  session_id: null,
  request_id: null,
  meta: null,
  action: null,
  timestamp: null,
  time: null,
  created_at: "",
};

let auditSeq = 0;
let auditDetailSeq = 0;

function auditFilterQuery(this: { auditEventType: string; auditEntityType: string; auditUserId: string },): string {
  let query = "";
  if (this.auditEventType) { query += `&event_type=${encodeURIComponent(this.auditEventType,)}`; }
  if (this.auditEntityType) { query += `&entity_type=${encodeURIComponent(this.auditEntityType,)}`; }
  if (this.auditUserId) { query += `&user_id=${encodeURIComponent(this.auditUserId,)}`; }
  return query;
}

export const adminAudit = {
  auditEntries: [] as AuditEntry[],
  auditPage: 1,
  auditTotal: 0,
  loadingAudit: false,
  auditError: "",
  auditEventType: "",
  auditEntityType: "",
  auditSearch: "",
  auditUserId: "",
  auditDetail: null as AuditEntry | null,
  auditDetailId: "",
  loadingAuditDetail: false,
  exportingAudit: false,

  /**
   * @returns {Promise<void>}
   */
  async loadAudit() {
    const seq = ++auditSeq;
    this.loadingAudit = true;
    this.auditError = "";
    try {
      let url = `/api/v1/admin/audit?page=${this.auditPage}&pageSize=${(this as any).pageSize}`;
      if (this.auditEventType) { url += `&event_type=${this.auditEventType}`; }
      if (this.auditEntityType) { url += `&entity_type=${this.auditEntityType}`; }
      if (this.auditSearch) { url += `&q=${encodeURIComponent(this.auditSearch,)}`; }
      if (this.auditUserId) { url += `&user_id=${encodeURIComponent(this.auditUserId,)}`; }
      const res = await apiFetch(url, { headers: { Accept: "application/json", }, },);
      if (seq !== auditSeq) { return; }
      if (!res.ok) {
        this.auditError = t("errors.loadFailed",);
        return;
      }

      const data = parseOr(AdminPaginatedEnvelope(AdminAuditRow,), await safeResponseJson(res,), EMPTY_ADMIN_AUDIT,);
      if (seq !== auditSeq) { return; }
      this.auditEntries = data.data;
      this.auditTotal = data.total;
    } catch (error) {
      if (seq !== auditSeq) { return; }
      log.warn("Network error loading audit",);
      this.auditError = getThrownErrorMessage(error, t("errors.loadFailed",),);
    } finally {
      if (seq === auditSeq) { this.loadingAudit = false; }
    }
  },
  get auditPages(): number {
    return Math.max(1, Math.ceil(this.auditTotal / (this as any).pageSize,),);
  },
  /**
   * @param {number} p
   * @returns {Promise<void>}
   */
  async goAuditPage(p: number,) {
    this.auditPage = p;
    await this.loadAudit();
  },
  /**
   * @returns {void}
   */
  searchAudit() {
    this.auditPage = 1;
    this.loadAudit();
  },
  /**
   * @returns {void}
   */
  clearAuditFilters() {
    this.auditSearch = "";
    this.auditUserId = "";
    this.auditEventType = "";
    this.auditEntityType = "";
    this.auditPage = 1;
    this.closeAuditDetail();
    this.loadAudit();
  },
  /**
   * @param {string} id
   * @returns {Promise<void>}
   */
  async loadAuditDetail(id: string,) {
    if (this.auditDetailId === id && this.auditDetail) { return; }
    const seq = ++auditDetailSeq;
    this.auditDetailId = id;
    this.loadingAuditDetail = true;
    this.auditError = "";
    try {
      const res = await apiFetch(`/api/v1/admin/audit/${encodeURIComponent(id,)}`, {
        headers: { Accept: "application/json", },
      },);

      if (seq !== auditDetailSeq) { return; }
      if (!res.ok) {
        this.auditDetail = null;
        this.auditError = t("errors.loadFailed",);
        return;
      }

      this.auditDetail = parseOr(AdminAuditRow, await safeResponseJson(res,), AUDIT_DETAIL_FALLBACK,);
    } catch (error) {
      if (seq !== auditDetailSeq) { return; }
      this.auditDetail = null;
      this.auditError = getThrownErrorMessage(error, t("errors.loadFailed",),);
    } finally {
      if (seq === auditDetailSeq) { this.loadingAuditDetail = false; }
    }
  },
  /**
   * @returns {void}
   */
  closeAuditDetail() {
    auditDetailSeq += 1;
    this.auditDetail = null;
    this.auditDetailId = "";
    this.loadingAuditDetail = false;
  },
  /**
   * @param {"json" | "csv"} format
   * @returns {Promise<void>}
   */
  async exportAudit(format: "json" | "csv",) {
    if (this.exportingAudit) { return; }
    this.exportingAudit = true;
    this.auditError = "";
    try {
      const res = await apiFetch(`/api/v1/admin/audit/export?format=${format}${auditFilterQuery.call(this,)}`, {
        headers: { Accept: format === "csv" ? "text/csv" : "application/json", },
      },);

      if (!res.ok) {
        this.auditError = t("errors.loadFailed",);
        return;
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob,);
      const anchor = document.createElement("a",);
      anchor.href = url;
      anchor.download = `audit-log.${format}`;
      document.body.appendChild(anchor,);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url,);
    } catch (error) {
      this.auditError = getThrownErrorMessage(error, t("errors.loadFailed",),);
    } finally {
      this.exportingAudit = false;
    }
  },
};

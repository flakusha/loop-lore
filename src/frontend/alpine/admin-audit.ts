// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { AdminAuditRow, AdminPaginatedEnvelope, } from "../../validation/schemas/responses";
import { t, } from "./i18n";
import { log as rootLog, } from "./logger";
import { parseOr, } from "./validation";

const log = rootLog.child({ module: "admin-audit", },);

type AuditEntry = AdminAuditRow;

const EMPTY_ADMIN_AUDIT = { data: [], total: 0, page: 1, pageSize: 50, };

let auditSeq = 0;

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
    } catch {
      if (seq !== auditSeq) { return; }
      log.warn("Network error loading audit",);
      this.auditError = t("errors.loadFailed",);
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
    this.loadAudit();
  },
};

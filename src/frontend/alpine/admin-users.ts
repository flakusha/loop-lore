// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { AdminPaginatedEnvelope, AdminUserRow, } from "../../validation/schemas/responses";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";
import { parseOr, } from "./validation";

const log = rootLog.child({ module: "admin-users", },);

type UserRow = AdminUserRow;

let usersSeq = 0;

const EMPTY_ADMIN_USERS = { data: [], total: 0, page: 1, pageSize: 50, };

export const adminUsers = {
  users: [] as UserRow[],
  userPage: 1,
  userTotal: 0,
  loadingUsers: false,
  usersError: "",
  confirmDeleteUser: "",
  editRoleUserId: "",
  editRoleValue: "",
  userSearch: "",
  userRoleFilter: "",
  userStatusFilter: "",

  /**
   * @returns {Promise<void>}
   */
  async loadUsers() {
    const seq = ++usersSeq;
    this.loadingUsers = true;
    this.usersError = "";
    try {
      const self = this as any;
      let url = `/api/v1/admin/users?page=${self.userPage}&pageSize=${self.pageSize}`;
      if (self.userSearch) { url += `&q=${encodeURIComponent(self.userSearch,)}`; }
      if (self.userRoleFilter) { url += `&role=${self.userRoleFilter}`; }
      if (self.userStatusFilter) { url += `&status=${self.userStatusFilter}`; }
      const res = await apiFetch(url, { headers: { Accept: "application/json", }, },);
      if (seq !== usersSeq) { return; }
      if (!res.ok) {
        this.usersError = t("errors.loadFailed",);
        return;
      }

      const data = parseOr(AdminPaginatedEnvelope(AdminUserRow,), await safeResponseJson(res,), EMPTY_ADMIN_USERS,);
      if (seq !== usersSeq) { return; }
      this.users = data.data;
      this.userTotal = data.total;
    } catch (error) {
      if (seq !== usersSeq) { return; }
      const status = (error as { status?: number }).status;
      log.warn("Network error loading users",);
      this.usersError = typeof status === "number" && error instanceof Error && error.message
        ? error.message
        : t("errors.loadFailed",);
    } finally {
      if (seq === usersSeq) { this.loadingUsers = false; }
    }
  },
  get userPages(): number {
    return Math.max(1, Math.ceil(this.userTotal / (this as any).pageSize,),);
  },
  /**
   * @param {number} p
   * @returns {Promise<void>}
   */
  async goUsersPage(p: number,) {
    this.userPage = p;
    await this.loadUsers();
  },
  /**
   * @param {UserRow} u
   * @returns {void}
   */
  startEditRole(u: UserRow,) {
    this.editRoleUserId = u.id;
    this.editRoleValue = u.role;
  },
  /**
   * @returns {void}
   */
  cancelEditRole() {
    this.editRoleUserId = "";
    this.editRoleValue = "";
  },
  /**
   * @returns {Promise<void>}
   */
  async saveRole() {
    if (!this.editRoleUserId) { return; }
    try {
      const res = await apiFetch(`/api/v1/admin/users/${this.editRoleUserId}/role`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ role: this.editRoleValue, },),
      },);

      if (res.ok) {
        showToast("success", t("toasts.roleUpdated",),);
        this.cancelEditRole();
        await this.loadUsers();
      } else {
        const err = await safeResponseJson(res,) as any;
        if (err === null) { throw new Error("Malformed JSON response",); }
        showToast("error", err.error || t("toasts.failed",),);
      }
    } catch (error) {
      const status = (error as { status?: number }).status;
      showToast(
        "error",
        typeof status === "number" && error instanceof Error && error.message
          ? error.message
          : t("toasts.networkError",),
      );
    }
  },
  /**
   * @param {string} userId
   * @returns {Promise<void>}
   */
  async deleteUser(userId: string,) {
    if (this.confirmDeleteUser !== userId) { return; }
    try {
      const res = await apiFetch(`/api/v1/admin/users/${userId}`, { method: "DELETE", },);
      if (res.ok) {
        showToast("success", t("toasts.userDeleted",),);
        this.confirmDeleteUser = "";
        await this.loadUsers();
        await (this as any).loadOverview();
      } else {
        const err = await safeResponseJson(res,) as any;
        if (err === null) { throw new Error("Malformed JSON response",); }
        showToast("error", err.error || t("toasts.failed",),);
      }
    } catch (error) {
      const status = (error as { status?: number }).status;
      showToast(
        "error",
        typeof status === "number" && error instanceof Error && error.message
          ? error.message
          : t("toasts.networkError",),
      );
    }
  },
  /**
   * @returns {void}
   */
  searchUsers() {
    this.userPage = 1;
    this.loadUsers();
  },
  /**
   * @returns {void}
   */
  clearUserFilters() {
    this.userSearch = "";
    this.userRoleFilter = "";
    this.userStatusFilter = "";
    this.userPage = 1;
    this.loadUsers();
  },
};

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin user worktree-grants panel state (Users tab section).
 *
 * Talks to the shipped routes in src/routes/admin/user-worktree-grants.ts:
 *   GET    /api/v1/admin/user-worktree-grants/:userId        audit list (revoked/expired included)
 *   POST   /api/v1/admin/user-worktree-grants                create single-segment grant
 *   DELETE /api/v1/admin/user-worktree-grants/:userId/:ref    revoke (row stays as audit)
 *
 * User selection reuses the existing admin users list endpoint
 * (GET /admin/users?page&pageSize&q) as a paged/searched picker
 * (pageSize 100) instead of free-text user ids.
 */
import { safeResponseJson, } from "../../utils";
import { toDate, } from "../../utils/date";
import { AdminPaginatedEnvelope, AdminUserRow, } from "../../validation/schemas/responses";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { parseOr, } from "./validation";

export interface WorktreeGrant {
  id: string;
  userId: string;
  worktreeRef: string;
  grantedBy: string;
  grantedAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
}

export interface WorktreeGrantUser {
  id: string;
  username: string;
}

export type WorktreeGrantStateLabel = "active" | "revoked" | "expired";

/** Alpine component state for the worktree-grants section. */
export interface AdminWorktreeGrantsState {
  pickerUsers: WorktreeGrantUser[];
  pickerPage: number;
  pickerTotal: number;
  pickerSearch: string;
  selectedUserId: string;
  worktreeRef: string;
  expiresAtInput: string;
  grants: WorktreeGrant[];
  loadingUsers: boolean;
  loadingGrants: boolean;
  creating: boolean;
  revoking: boolean;
  revokeTarget: WorktreeGrant | null;
  error: string;
  message: string;
  loadPickerUsers(): Promise<void>;
  searchPickerUsers(): Promise<void>;
  goPickerPage(page: number,): Promise<void>;
  loadGrants(): Promise<void>;
  createGrant(): Promise<void>;
  beginRevoke(grant: WorktreeGrant,): void;
  cancelRevoke(): void;
  confirmRevoke(): Promise<void>;
  grantState(grant: WorktreeGrant,): WorktreeGrantStateLabel;
}

/** Surface the refusal code + message from an error envelope, else the fallback. */
async function refusalText(res: Response, fallbackKey: string,): Promise<string> {
  const body = (await safeResponseJson(res,)) as
    | { error?: string; message?: string; code?: string }
    | null;

  const text = body?.message ?? body?.error;
  if (!text) { return t(fallbackKey,); } // i18n-dynamic-key
  return body?.code ? `${body.code}: ${text}` : text;
}

function focusSoon(selector: string,): void {
  if (typeof document === "undefined") { return; }
  const run = (): void => {
    document.querySelector<HTMLElement>(selector,)?.focus();
  };

  if (typeof globalThis.requestAnimationFrame === "function") {
    globalThis.requestAnimationFrame(run,);
  } else {
    run();
  }
}

/**
 * Build a fresh worktree-grants panel state. Registered globally so the panel
 * partial can use `x-data="adminWorktreeGrants()" x-init="loadPickerUsers()"`.
 * @returns {AdminWorktreeGrantsState}
 */
export function createAdminWorktreeGrants(): AdminWorktreeGrantsState {
  return {
    pickerUsers: [],
    pickerPage: 1,
    pickerTotal: 0,
    pickerSearch: "",
    selectedUserId: "",
    worktreeRef: "",
    expiresAtInput: "",
    grants: [],
    loadingUsers: false,
    loadingGrants: false,
    creating: false,
    revoking: false,
    revokeTarget: null,
    error: "",
    message: "",

    async loadPickerUsers() {
      if (this.loadingUsers) { return; }
      this.loadingUsers = true;
      try {
        const q = this.pickerSearch.trim();
        const url = `/api/v1/admin/users?page=${this.pickerPage}&pageSize=100${
          q ? `&q=${encodeURIComponent(q,)}` : ""
        }`;

        const res = await apiFetch(url, {
          headers: { Accept: "application/json", },
        },);

        if (!res.ok) {
          this.error = await refusalText(res, "admin.worktreeGrants.usersFailed",);
          return;
        }

        const data = parseOr(
          AdminPaginatedEnvelope(AdminUserRow,),
          await safeResponseJson(res,),
          { data: [], total: 0, page: 1, pageSize: 100, },
        );

        this.pickerUsers = data.data.map((u,) => ({ id: u.id, username: u.username, }));
        this.pickerTotal = data.total;
        this.pickerPage = data.page;
        // A selection from another page/search is not in the <select>:
        // clear it (and its grants) instead of acting on an invisible user.
        if (this.selectedUserId && !this.pickerUsers.some((u,) => u.id === this.selectedUserId)) {
          this.selectedUserId = "";
          this.grants = [];
          this.revokeTarget = null;
        }
      } catch (error) {
        this.error = error instanceof Error ? error.message : t("admin.worktreeGrants.usersFailed",);
      } finally {
        this.loadingUsers = false;
      }
    },

    async searchPickerUsers() {
      this.pickerPage = 1;
      await this.loadPickerUsers();
    },

    async goPickerPage(page: number,) {
      const pages = Math.max(1, Math.ceil(this.pickerTotal / 100,),);
      this.pickerPage = Math.min(Math.max(1, page,), pages,);
      await this.loadPickerUsers();
    },

    async loadGrants() {
      this.error = "";
      this.message = "";
      this.revokeTarget = null;
      if (!this.selectedUserId) {
        this.grants = [];
        return;
      }

      if (this.loadingGrants) { return; }
      this.loadingGrants = true;
      try {
        const res = await apiFetch(
          `/api/v1/admin/user-worktree-grants/${encodeURIComponent(this.selectedUserId,)}`,
          { headers: { Accept: "application/json", }, },
        );

        if (!res.ok) {
          this.error = await refusalText(res, "admin.worktreeGrants.loadFailed",);
          return;
        }

        const body = (await safeResponseJson(res,)) as { data?: { grants?: WorktreeGrant[] } } | null;
        this.grants = Array.isArray(body?.data?.grants,) ? body.data.grants : [];
      } catch (error) {
        this.error = error instanceof Error ? error.message : t("admin.worktreeGrants.loadFailed",);
      } finally {
        this.loadingGrants = false;
      }
    },

    async createGrant() {
      if (this.creating) { return; }
      const worktreeRef = this.worktreeRef.trim();
      if (!this.selectedUserId || !worktreeRef) {
        this.error = t("admin.worktreeGrants.required",);
        return;
      }

      let expiresAt: string | undefined;
      if (this.expiresAtInput) {
        const parsed = toDate(this.expiresAtInput,);
        if (Number.isNaN(parsed.getTime(),)) {
          this.error = t("admin.worktreeGrants.required",);
          return;
        }

        expiresAt = parsed.toISOString();
      }

      this.creating = true;
      this.error = "";
      this.message = "";
      try {
        const res = await apiFetch("/api/v1/admin/user-worktree-grants", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: jsonBody({
            userId: this.selectedUserId,
            worktreeRef,
            ...(expiresAt === undefined ? {} : { expiresAt, }),
          },),
        },);

        if (!res.ok) {
          this.error = await refusalText(res, "admin.worktreeGrants.createFailed",);
          return;
        }

        this.worktreeRef = "";
        this.expiresAtInput = "";
        await this.loadGrants();
        this.message = t("admin.worktreeGrants.createDone",);
      } catch (error) {
        this.error = error instanceof Error ? error.message : t("admin.worktreeGrants.createFailed",);
      } finally {
        this.creating = false;
      }
    },

    beginRevoke(grant: WorktreeGrant,) {
      this.revokeTarget = grant;
      this.error = "";
      this.message = "";
      focusSoon("[data-testid='wtg-revoke-confirm']",);
    },

    cancelRevoke() {
      this.revokeTarget = null;
    },

    async confirmRevoke() {
      if (this.revoking || !this.revokeTarget) { return; }
      const target = this.revokeTarget;
      this.revoking = true;
      this.error = "";
      this.message = "";
      try {
        const res = await apiFetch(
          `/api/v1/admin/user-worktree-grants/${encodeURIComponent(target.userId,)}/${
            encodeURIComponent(target.worktreeRef,)
          }`,
          { method: "DELETE", headers: { Accept: "application/json", }, },
        );

        if (!res.ok) {
          this.error = await refusalText(res, "admin.worktreeGrants.revokeFailed",);
          return;
        }

        this.revokeTarget = null;
        await this.loadGrants();
        this.message = t("admin.worktreeGrants.revokeDone",);
      } catch (error) {
        this.error = error instanceof Error ? error.message : t("admin.worktreeGrants.revokeFailed",);
      } finally {
        this.revoking = false;
      }
    },

    grantState(grant: WorktreeGrant,) {
      if (grant.revokedAt) { return "revoked"; }
      if (grant.expiresAt && toDate(grant.expiresAt,).getTime() <= Date.now()) { return "expired"; }
      return "active";
    },
  };
}

(globalThis as unknown as Record<string, unknown>).adminWorktreeGrants = createAdminWorktreeGrants;

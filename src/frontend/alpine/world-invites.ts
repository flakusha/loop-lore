// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";
import type { WorldEditState, WorldInviteRow, } from "./world-types";

const log = rootLog.child({ module: "world-invites", },);

export const worldInvites: Partial<WorldEditState> & ThisType<WorldEditState> = {
  invites: [] as WorldInviteRow[],
  loadingInvites: false,
  invitesLoaded: false,
  invitesError: "",
  newInviteMaxUses: "",
  showInviteForm: false,

  /**
   * @returns {Promise<void>}
   */
  async loadInvites() {
    const worldId = this.worldId;
    if (!worldId) { return; }
    this.loadingInvites = true;
    this.invitesError = "";
    try {
      const res = await apiFetch(`/api/v1/worlds/${worldId}/invites`,);
      if (this.worldId !== worldId) { return; }
      if (!res.ok) {
        this.invitesError = t("errors.loadFailed",);
        return;
      }

      const body = await safeResponseJson(res,) as Record<string, any>;
      if (this.worldId !== worldId) { return; }
      if (body === null) {
        throw new Error("Malformed JSON response",);
      }

      const rows = (body.data || []) as WorldInviteRow[];
      this.invites = rows;
      this.invitesLoaded = true;
    } catch (error) {
      if (this.worldId !== worldId) { return; }
      log.warn("loadInvites failed", { error: String(error,), },);
      this.invitesError = getThrownErrorMessage(error, t("errors.loadFailed",),);
    } finally {
      if (this.worldId === worldId) { this.loadingInvites = false; }
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async createInvite() {
    if (!this.worldId) { return; }
    const trimmed = this.newInviteMaxUses.trim();
    const maxUses = trimmed ? Number(trimmed,) : null;
    if (maxUses !== null && (!Number.isInteger(maxUses,) || maxUses < 1)) {
      showToast("error", t("toasts.maxUsesPositiveInteger",),);
      return;
    }

    try {
      const res = await apiFetch(`/api/v1/worlds/${this.worldId}/invites`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ maxUses, },),
      },);

      if (res.ok) {
        const invite = (await safeResponseJson(res,)) as WorldInviteRow;
        if (invite === null) {
          throw new Error("Malformed JSON response",);
        }

        this.invites = [invite, ...this.invites,];
        this.newInviteMaxUses = "";
        this.showInviteForm = false;
        await this.copyInviteCode(invite.code,);
        showToast("success", t("toasts.inviteCreatedAndCopied", { code: invite.code, },),);
      } else {
        const err = await safeResponseJson(res,) as Record<string, any>;
        if (err === null) {
          throw new Error("Malformed JSON response",);
        }

        showToast("error", err.error || t("toasts.failedCreateInvite",),);
      }
    } catch {
      showToast("error", t("toasts.networkError",),);
    }
  },

  /**
   * @param {string} code
   * @returns {Promise<void>}
   */
  async copyInviteCode(code: string,) {
    if (!navigator.clipboard) { return; }
    try {
      await navigator.clipboard.writeText(code,);
    } catch (error) {
      log.warn("copyInviteCode failed", { error: String(error,), },);
    }
  },

  /**
   * @param {string} inviteId
   * @returns {Promise<void>}
   */
  async revokeInvite(inviteId: string,) {
    if (!this.worldId) { return; }
    const invite = this.invites.find((row,) => row.id === inviteId);
    if (!invite) { return; }
    if (!confirm(t("worlds.revokeInviteConfirm", { code: invite.code, },),)) { return; }
    try {
      const res = await apiFetch(`/api/v1/worlds/${this.worldId}/invites/${inviteId}`, {
        method: "DELETE",
      },);

      if (res.ok) {
        const remaining: WorldInviteRow[] = [];
        for (const row of this.invites) {
          if (row.id !== inviteId) { remaining.push(row,); }
        }

        this.invites = remaining;
        showToast("success", t("toasts.inviteRevoked",),);
      } else {
        const err = await safeResponseJson(res,) as Record<string, any>;
        if (err === null) {
          throw new Error("Malformed JSON response",);
        }

        showToast("error", err.error || t("toasts.failedRevokeInvite",),);
      }
    } catch {
      showToast("error", t("toasts.networkError",),);
    }
  },
};

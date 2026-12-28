// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Chat invites: create/copy/revoke per-chat invite codes + redeem ──
//
// Mirrors world-invites.ts (world-scoped) for the chat-scoped endpoints in
// src/routes/invites.ts: POST/GET /api/v1/chats/:id/invites,
// DELETE /api/v1/chats/:id/invites/:inviteId, POST /api/v1/invites/:code/join.
// Owner-gated server-side (isChatOwner); 404 on non-owned chats.
import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import type { ChatInviteRow, } from "./chat-types/world-channels";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import type { ChatState, } from "./types";

export const chatInvites: Partial<ChatState> & ThisType<ChatState> = {
  _chatInvites: [] as ChatInviteRow[],
  _chatInvitesLoading: false,
  _chatInvitesLoaded: false,
  _chatInvitesError: "",
  _newChatInviteMaxUses: "",
  _showChatInviteForm: false,
  _chatJoinCode: "",
  /**
   * @returns {Promise<void>}
   */
  async loadChatInvites() {
    const chatId = this.activeChat;
    if (!chatId) { return; }
    this._chatInvitesLoading = true;
    this._chatInvitesError = "";
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/invites`,);
      if (this.activeChat !== chatId) { return; }
      if (!res.ok) {
        this._chatInvitesError = t("errors.loadFailed",);
        return;
      }

      const body = (await safeResponseJson(res,)) as ({ data?: ChatInviteRow[] }) | null;
      if (body === null) { throw new Error("Malformed JSON response",); }
      // Stale-response guard: the user switched chats while this fetch was in flight.
      if (this.activeChat !== chatId) { return; }
      this._chatInvites = body.data ?? [];
      this._chatInvitesLoaded = true;
    } catch (error) {
      if (this.activeChat !== chatId) { return; }
      this._chatInvitesError = getThrownErrorMessage(error, t("errors.loadFailed",),);
    } finally {
      if (this.activeChat === chatId) { this._chatInvitesLoading = false; }
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async createChatInvite() {
    const chatId = this.activeChat;
    if (!chatId) { return; }
    const trimmed = this._newChatInviteMaxUses.trim();
    const maxUses = trimmed ? Number(trimmed,) : null;
    if (maxUses !== null && (!Number.isInteger(maxUses,) || maxUses < 1)) {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.maxUsesPositiveInteger",), },);
      return;
    }

    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/invites`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ maxUses, },),
      },);

      if (this.activeChat !== chatId) { return; }
      if (res.ok) {
        const parsed = await safeResponseJson(res,) as any;
        if (this.activeChat !== chatId) { return; }
        if (parsed === null) { throw new Error("Malformed JSON response",); }
        const invite = parsed as ChatInviteRow;
        this._chatInvites = [invite, ...this._chatInvites,];
        this._newChatInviteMaxUses = "";
        this._showChatInviteForm = false;
        await this.copyChatInviteCode(invite.code,);
        this.$dispatch?.("show-toast", {
          type: "success",
          message: t("toasts.inviteCreatedAndCopied", { code: invite.code, },),
        },);
      } else {
        const err = (await safeResponseJson(res,)) as ({ error?: string }) | null;
        if (this.activeChat !== chatId) { return; }
        if (err === null) { throw new Error("Malformed JSON response",); }
        this.$dispatch?.("show-toast", { type: "error", message: err.error ?? t("toasts.failedCreateInvite",), },);
      }
    } catch {
      if (this.activeChat !== chatId) { return; }
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkError",), },);
    }
  },

  /**
   * @param {string} code
   * @returns {Promise<void>}
   */
  async copyChatInviteCode(code: string,) {
    if (!navigator.clipboard) { return; }
    try {
      await navigator.clipboard.writeText(code,);
    } catch { /* clipboard unavailable — code already shown in panel */ }
  },

  /**
   * @param {string} inviteId
   * @returns {Promise<void>}
   */
  async revokeChatInvite(inviteId: string,) {
    const chatId = this.activeChat;
    if (!chatId) { return; }
    const invite = this._chatInvites.find((row,) => row.id === inviteId);
    if (!invite) { return; }
    if (!confirm(t("worlds.revokeInviteConfirm", { code: invite.code, },),)) { return; }
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/invites/${inviteId}`, {
        method: "DELETE",
      },);

      if (this.activeChat !== chatId) { return; }

      if (res.ok || res.status === 204) {
        this._chatInvites = this._chatInvites.filter((row,) => row.id !== inviteId);
        this.$dispatch?.("show-toast", { type: "success", message: t("toasts.inviteRevoked",), },);
      } else {
        const err = (await safeResponseJson(res,)) as ({ error?: string }) | null;
        if (this.activeChat !== chatId) { return; }
        if (err === null) { throw new Error("Malformed JSON response",); }
        this.$dispatch?.("show-toast", { type: "error", message: err.error ?? t("toasts.failedRevokeInvite",), },);
      }
    } catch {
      if (this.activeChat !== chatId) { return; }
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkError",), },);
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async joinChatByCode() {
    const code = (this._chatJoinCode || "").trim();
    if (!code) {
      this.$dispatch?.("show-toast", { type: "warning", message: t("toasts.enterChatInviteCode",), },);
      return;
    }

    try {
      const res = await apiFetch(`/api/v1/invites/${encodeURIComponent(code,)}/join`, {
        method: "POST",
      },);

      if (!res.ok) {
        const body = (await safeResponseJson(res,)) as ({ message?: string; error?: string }) | null;
        if (body === null) { throw new Error("Malformed JSON response",); }
        this.$dispatch?.("show-toast", {
          type: "error",
          message: body.message ?? body.error ?? t("toasts.couldNotJoinChat",),
        },);

        return;
      }

      const outcome = (await safeResponseJson(res,)) as ({ chatId?: string; alreadyMember?: boolean }) | null;
      if (outcome === null) { throw new Error("Malformed JSON response",); }
      this._chatJoinCode = "";
      this.$dispatch?.("show-toast", {
        type: "success",
        message: t(outcome.alreadyMember ? "toasts.alreadyChatMember" : "toasts.joinedChat",),
      },);

      await this.loadChats?.();
      if (typeof outcome.chatId === "string" && outcome.chatId) {
        await this.selectChat?.(outcome.chatId,);
      }
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkError",), },);
    }
  },
};

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── NSFW moderation page (views/nsfw-moderation.html) ──
// Speaks the JSON contract in src/routes/nsfw-moderation/* (mounted at
// /api/v1/nsfw/moderation via src/routes/v1/content-surface.ts):
//   GET  audit/:userId            GET  appeals/pending
//   POST block|unblock|ban|unban|shadow|unshadow
//   PUT  appeals/:id/review       POST appeals/:id/execute
//   PUT  chat/:chatId             PUT  world/:worldId
//   GET  effective/:chatId
// `performedBy`/reviewer/executor are session-derived server-side; this
// client never sends them (the backend rejects forged `performedBy`).

import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { t, } from "./i18n";
import { jsonBody, } from "./json";

const BASE = "/api/v1/nsfw/moderation";

export interface ModAuditRow {
  id: string;
  actionType: string;
  targetUserId: string;
  performedBy: string;
  reason: string;
  createdAt: string;
}

export interface ModAppealRow {
  id: string;
  userId: string;
  actionId: string;
  reason: string;
  createdAt: string;
}

export type ModActionKind = "block" | "unblock" | "ban" | "unban" | "shadow" | "unshadow";
export type ModOverride = "enabled" | "disabled" | "";

export function createNsfwModerationPage() {
  return {
    modTargetUserId: "",
    modReason: "",
    modAudit: [] as ModAuditRow[],
    modAppeals: [] as ModAppealRow[],
    modReviewNotes: {} as Record<string, string>,
    modChatId: "",
    modWorldId: "",
    modChatOverride: "" as ModOverride,
    modWorldOverride: "" as ModOverride,
    modEffective: "" as string,
    modBusy: false,
    modStatus: "",
    modError: "",

    /**
     * @returns {Promise<void>}
     */
    async init() {
      const search = globalThis.location?.search ?? "";
      this.modTargetUserId = new URLSearchParams(search,).get("userId",) ?? "";
      await Promise.allSettled([this.loadAppeals(), this.modTargetUserId ? this.loadAudit() : undefined,],);
    },

    /**
     * @returns {Promise<void>}
     */
    async loadAudit() {
      if (!this.modTargetUserId.trim()) { return; }
      await this.run(async () => {
        const res = await apiFetch(`${BASE}/audit/${encodeURIComponent(this.modTargetUserId.trim(),)}?limit=100`,);
        const d = await safeResponseJson(res,) as { data?: ModAuditRow[] } | null;
        if (d === null) { throw new Error("Malformed JSON response",); }
        this.modAudit = d.data ?? [];
      },);
    },

    /**
     * @returns {Promise<void>}
     */
    async loadAppeals() {
      await this.run(async () => {
        const res = await apiFetch(`${BASE}/appeals/pending?limit=50`,);
        const d = await safeResponseJson(res,) as { data?: ModAppealRow[] } | null;
        if (d === null) { throw new Error("Malformed JSON response",); }
        this.modAppeals = d.data ?? [];
      },);
    },

    /**
     * @param {ModActionKind} kind
     * @returns {Promise<void>}
     */
    async runAction(kind: ModActionKind,) {
      const targetUserId = this.modTargetUserId.trim();
      // `unblockBody` is target-only; every other kind requires a reason.
      if (!targetUserId || (kind !== "unblock" && !this.modReason.trim())) { return; }
      await this.run(async () => {
        await apiFetch(`${BASE}/${kind}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody(kind === "unblock" ? { targetUserId, } : { targetUserId, reason: this.modReason.trim(), },),
        },);

        await this.loadAudit();
        this.modStatus = t("admin.nsfwAudit.actionDone",);
      },);
    },

    /**
     * @param {string} appealId
     * @param {"approved" | "denied"} status
     * @returns {Promise<void>}
     */
    async reviewAppeal(appealId: string, status: "approved" | "denied",) {
      const reviewNote = (this.modReviewNotes[appealId] ?? "").trim();
      if (!reviewNote) { return; }
      await this.run(async () => {
        await apiFetch(`${BASE}/appeals/${encodeURIComponent(appealId,)}/review`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ status, reviewNote, },),
        },);

        this.modReviewNotes[appealId] = "";
        await this.loadAppeals();
        this.modStatus = t("admin.nsfwAudit.appealReviewed",);
      },);
    },

    /**
     * @param {string} appealId
     * @returns {Promise<void>}
     */
    async executeAppeal(appealId: string,) {
      await this.run(async () => {
        await apiFetch(`${BASE}/appeals/${encodeURIComponent(appealId,)}/execute`, { method: "POST", },);
        await Promise.allSettled([this.loadAppeals(), this.loadAudit(),],);
        this.modStatus = t("admin.nsfwAudit.appealExecuted",);
      },);
    },

    /**
     * @returns {Promise<void>}
     */
    async setChatOverride() {
      if (!this.modChatId.trim()) { return; }
      await this.putOverride(`/chat/${encodeURIComponent(this.modChatId.trim(),)}`, this.modChatOverride,);
    },

    /**
     * @returns {Promise<void>}
     */
    async setWorldOverride() {
      if (!this.modWorldId.trim()) { return; }
      await this.putOverride(`/world/${encodeURIComponent(this.modWorldId.trim(),)}`, this.modWorldOverride,);
    },

    /**
     * @param {string} path
     * @param {ModOverride} value
     * @returns {Promise<void>}
     */
    async putOverride(path: string, value: ModOverride,) {
      await this.run(async () => {
        await apiFetch(`${BASE}${path}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ override: value === "" ? null : value, },),
        },);

        this.modStatus = t("admin.nsfwAudit.overrideSaved",);
      },);
    },

    /**
     * @returns {Promise<void>}
     */
    async loadEffective() {
      if (!this.modChatId.trim()) { return; }
      await this.run(async () => {
        const res = await apiFetch(`${BASE}/effective/${encodeURIComponent(this.modChatId.trim(),)}`,);
        const d = await safeResponseJson(res,) as { data?: { enabled: boolean; source: string } } | null;
        if (d === null) { throw new Error("Malformed JSON response",); }
        this.modEffective = d.data ? `${d.data.enabled ? "enabled" : "disabled"} (${d.data.source})` : "";
      },);
    },

    /**
     * @param {() => Promise<void>} fn
     * @returns {Promise<void>}
     */
    async run(fn: () => Promise<void>,) {
      this.modBusy = true;
      this.modError = "";
      this.modStatus = "";
      try {
        await fn();
      } catch (error) {
        this.modError = getThrownErrorMessage(error, t("errors.loadFailed",),);
      } finally {
        this.modBusy = false;
      }
    },
  };
}

(globalThis as unknown as Record<string, unknown>).nsfwModerationPage = createNsfwModerationPage;

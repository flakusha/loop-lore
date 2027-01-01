// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Admin agent tokens panel ──
// Speaks the routes in src/routes/admin/agent-tokens.ts (mounted at
// /api/v1/admin/agent-tokens via src/routes/v1/admin-surface.ts):
//   POST   /        { scope, ttlMs? } -> { data: { id, scope, expiresAt, token } }
//   DELETE /:id     -> { data: { id, revokedAt } }
// There is NO list endpoint, so this panel only tracks tokens minted in
// this session (id/scope/expiry — never the plaintext) and can revoke a
// token by a pasted id. The plaintext lives only in `agentMintedToken`
// while the show-once modal is open, mirroring admin-integration-tokens.ts.

import { safeResponseJson, } from "../../utils";
import { toDate, } from "../../utils/date";
import { getThrownErrorMessage, } from "../fe-fetch";
import { t, } from "./i18n";
import { jsonBody, } from "./json";

const BASE = "/api/v1/admin/agent-tokens";

export const AGENT_TOKEN_SCOPES = [
  "agent:worktree",
  "agent:check",
  "agent:commit",
  "agent:finalize",
  "agent:tickets",
] as const;

export type AgentTokenScope = (typeof AGENT_TOKEN_SCOPES)[number];

export interface AgentTokenRow {
  id: string;
  scope: string;
  expiresAt: string;
  revokedAt: string | null;
}

export type AgentTokenStateLabel = "active" | "revoked" | "expired";

export function createAdminAgentTokens() {
  return {
    agentTokens: [] as AgentTokenRow[],
    agentBusy: false,
    agentError: "",
    agentStatus: "",
    agentNewScope: "agent:worktree" as AgentTokenScope,
    agentNewTtlHours: "",
    agentTokenModalOpen: false,
    agentMintedToken: null as string | null,
    agentMintedScope: "",
    agentMintedExpiresAt: "",
    agentRevokeId: "",
    agentRevokeTarget: null as AgentTokenRow | null,

    /**
     * @returns {Promise<void>}
     */
    async mintToken() {
      if (this.agentBusy) { return; }
      if (!(AGENT_TOKEN_SCOPES as readonly string[]).includes(this.agentNewScope,)) {
        this.agentError = t("admin.agentTokens.invalidScope",);
        return;
      }

      let ttlMs: number | undefined;
      if (this.agentNewTtlHours.trim()) {
        const hours = Number(this.agentNewTtlHours,);
        if (!Number.isFinite(hours,) || hours <= 0) {
          this.agentError = t("admin.agentTokens.invalidTtl",);
          return;
        }

        ttlMs = hours * 3_600_000;
      }

      await this.run(async () => {
        const res = await apiFetch(BASE, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            scope: this.agentNewScope,
            ...(ttlMs === undefined ? {} : { ttlMs, }),
          },),
        },);

        const d = (await safeResponseJson(res,)) as
          | { data?: { id?: string; scope?: string; expiresAt?: string; token?: string } }
          | null;

        const minted = d?.data;
        if (!minted?.token || !minted.id) { throw new Error("Malformed JSON response",); }
        // Show-once: memory-only until the modal closes (see closeTokenModal).
        this.agentMintedToken = minted.token;
        this.agentMintedScope = minted.scope ?? this.agentNewScope;
        this.agentMintedExpiresAt = minted.expiresAt ?? "";
        this.agentTokenModalOpen = true;
        const row: AgentTokenRow = {
          id: minted.id,
          scope: minted.scope ?? this.agentNewScope,
          expiresAt: minted.expiresAt ?? "",
          revokedAt: null,
        };

        if (!this.agentTokens.some((r,) => r.id === row.id)) { this.agentTokens.push(row,); }
        this.agentNewScope = "agent:worktree";
        this.agentNewTtlHours = "";
      },);
    },

    closeTokenModal() {
      this.agentMintedToken = null;
      this.agentMintedScope = "";
      this.agentMintedExpiresAt = "";
      this.agentTokenModalOpen = false;
      this.agentStatus = t("admin.agentTokens.mintDone",);
    },

    /**
     * @returns {Promise<void>}
     */
    async copyMintedToken() {
      if (!this.agentMintedToken) { return; }
      try {
        await navigator.clipboard.writeText(this.agentMintedToken,);
        this.agentStatus = t("admin.agentTokens.copied",);
      } catch {
        this.agentError = t("admin.agentTokens.copyFailed",);
      }
    },

    beginRevokeById() {
      const id = this.agentRevokeId.trim();
      if (!id) {
        this.agentError = t("admin.agentTokens.required",);
        return;
      }

      this.agentError = "";
      this.agentRevokeTarget = { id, scope: "", expiresAt: "", revokedAt: null, };
    },

    /**
     * @param {AgentTokenRow} row
     */
    beginRevoke(row: AgentTokenRow,) {
      this.agentError = "";
      this.agentRevokeTarget = row;
    },

    cancelRevoke() {
      this.agentRevokeTarget = null;
    },

    /**
     * @returns {Promise<void>}
     */
    async confirmRevoke() {
      if (this.agentBusy || !this.agentRevokeTarget) { return; }
      const id = this.agentRevokeTarget.id;
      await this.run(async () => {
        const res = await apiFetch(`${BASE}/${encodeURIComponent(id,)}`, { method: "DELETE", },);
        const d = (await safeResponseJson(res,)) as { data?: { revokedAt?: string } } | null;
        const row = this.agentTokens.find((r,) => r.id === id);
        if (row) { row.revokedAt = d?.data?.revokedAt ?? new Date().toISOString(); }
        this.agentRevokeTarget = null;
        this.agentRevokeId = "";
        this.agentStatus = t("admin.agentTokens.revoked",);
      },);
    },

    /**
     * @param {AgentTokenRow} row
     * @returns {AgentTokenStateLabel}
     */
    tokenState(row: AgentTokenRow,): AgentTokenStateLabel {
      if (row.revokedAt) { return "revoked"; }
      if (row.expiresAt && toDate(row.expiresAt,).getTime() <= Date.now()) { return "expired"; }
      return "active";
    },

    /**
     * @param {() => Promise<void>} fn
     * @returns {Promise<void>}
     */
    async run(fn: () => Promise<void>,) {
      this.agentBusy = true;
      this.agentError = "";
      this.agentStatus = "";
      try {
        await fn();
      } catch (error) {
        this.agentError = getThrownErrorMessage(error, t("errors.loadFailed",),);
      } finally {
        this.agentBusy = false;
      }
    },
  };
}

(globalThis as unknown as Record<string, unknown>).adminAgentTokens = createAdminAgentTokens;

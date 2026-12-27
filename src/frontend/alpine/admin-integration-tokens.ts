// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin integration-token panel state (System tab section).
 *
 * Talks to the shipped routes in src/routes/admin/integration-tokens.ts:
 *   GET    /api/v1/admin/integration-tokens      list (secret-free)
 *   POST   /api/v1/admin/integration-tokens      mint — raw token returned ONCE
 *   DELETE /api/v1/admin/integration-tokens/:id  revoke (row stays as audit)
 *
 * The minted raw token lives only in memory (`mintedToken`) while the
 * show-once modal is open; closing the modal clears it. It is never written
 * to storage, logged, or included in the list state. Integration tokens are
 * distinct from agent tokens and are never conflated with them here.
 */
import { safeResponseJson, } from "../../utils";
import { toDate, } from "../../utils/date";
import { t, } from "./i18n";
import { jsonBody, } from "./json";

export type IntegrationTokenScope = "read" | "chat-write";

export interface IntegrationTokenRow {
  id: string;
  name: string;
  scopes: IntegrationTokenScope;
  issuerAdminUserId: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  expiresAt: string | null;
}

export type IntegrationTokenStateLabel = "active" | "revoked" | "expired";

/** Alpine component state for the integration-tokens section. */
export interface AdminIntegrationTokensState {
  tokens: IntegrationTokenRow[];
  loading: boolean;
  minting: boolean;
  revoking: boolean;
  newName: string;
  newScope: IntegrationTokenScope;
  newExpiresAt: string;
  tokenModalOpen: boolean;
  mintedToken: string | null;
  mintedName: string;
  mintedExpiresAt: string;
  revokeTarget: IntegrationTokenRow | null;
  error: string;
  message: string;
  loadTokens(): Promise<void>;
  mintToken(): Promise<void>;
  closeTokenModal(): void;
  copyMintedToken(): Promise<void>;
  beginRevoke(token: IntegrationTokenRow,): void;
  cancelRevoke(): void;
  confirmRevoke(): Promise<void>;
  tokenState(token: IntegrationTokenRow,): IntegrationTokenStateLabel;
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

/** Pick only the secret-free list fields, so a stray secret can never enter list state. */
function toTokenRow(raw: Record<string, unknown>,): IntegrationTokenRow {
  return {
    id: String(raw.id ?? "",),
    name: String(raw.name ?? "",),
    scopes: raw.scopes === "chat-write" ? "chat-write" : "read",
    issuerAdminUserId: String(raw.issuerAdminUserId ?? "",),
    createdAt: String(raw.createdAt ?? "",),
    lastUsedAt: typeof raw.lastUsedAt === "string" ? raw.lastUsedAt : null,
    revokedAt: typeof raw.revokedAt === "string" ? raw.revokedAt : null,
    expiresAt: typeof raw.expiresAt === "string" ? raw.expiresAt : null,
  };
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
 * Build a fresh integration-tokens panel state. Registered globally so the
 * panel partial can use `x-data="adminIntegrationTokens()" x-init="loadTokens()"`.
 * @returns {AdminIntegrationTokensState}
 */
export function createAdminIntegrationTokens(): AdminIntegrationTokensState {
  return {
    tokens: [],
    loading: false,
    minting: false,
    revoking: false,
    newName: "",
    newScope: "read",
    newExpiresAt: "",
    tokenModalOpen: false,
    mintedToken: null,
    mintedName: "",
    mintedExpiresAt: "",
    revokeTarget: null,
    error: "",
    message: "",

    async loadTokens() {
      if (this.loading) { return; }
      this.loading = true;
      this.error = "";
      try {
        const res = await apiFetch("/api/v1/admin/integration-tokens", {
          headers: { Accept: "application/json", },
        },);

        if (!res.ok) {
          this.error = await refusalText(res, "admin.integrationTokens.loadFailed",);
          return;
        }

        const body = (await safeResponseJson(res,)) as { data?: unknown } | null;
        const rows = Array.isArray(body?.data,) ? body.data : [];
        this.tokens = rows.map((row,) => toTokenRow(row as Record<string, unknown>,));
      } catch (error) {
        this.error = error instanceof Error ? error.message : t("admin.integrationTokens.loadFailed",);
      } finally {
        this.loading = false;
      }
    },

    async mintToken() {
      if (this.minting) { return; }
      const name = this.newName.trim();
      if (!name) {
        this.error = t("admin.integrationTokens.required",);
        return;
      }

      // Omitted expiry -> server stamps 24h; requested instants clamp to 7d.
      // The panel states both facts instead of implying omitted = never-expires.
      let expiresAt: string | undefined;
      if (this.newExpiresAt) {
        const parsed = toDate(this.newExpiresAt,);
        if (Number.isNaN(parsed.getTime(),)) {
          this.error = t("admin.integrationTokens.required",);
          return;
        }

        expiresAt = parsed.toISOString();
      }

      this.minting = true;
      this.error = "";
      this.message = "";
      try {
        const res = await apiFetch("/api/v1/admin/integration-tokens", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: jsonBody({
            name,
            scopes: this.newScope,
            ...(expiresAt === undefined ? {} : { expiresAt, }),
          },),
        },);

        if (!res.ok) {
          this.error = await refusalText(res, "admin.integrationTokens.mintFailed",);
          return;
        }

        const body = (await safeResponseJson(res,)) as
          | { data?: { name?: string; expiresAt?: string; token?: string } }
          | null;

        const minted = body?.data;
        if (!minted?.token) {
          this.error = t("admin.integrationTokens.mintFailed",);
          return;
        }

        // Show-once: memory-only until the modal closes (see closeTokenModal).
        this.mintedToken = minted.token;
        this.mintedName = minted.name ?? name;
        this.mintedExpiresAt = minted.expiresAt ?? "";
        this.tokenModalOpen = true;
        this.newName = "";
        this.newExpiresAt = "";
        this.newScope = "read";
        focusSoon("[data-testid='it-token-close']",);
        await this.loadTokens();
      } catch (error) {
        this.error = error instanceof Error ? error.message : t("admin.integrationTokens.mintFailed",);
      } finally {
        this.minting = false;
      }
    },

    closeTokenModal() {
      this.mintedToken = null;
      this.mintedName = "";
      this.mintedExpiresAt = "";
      this.tokenModalOpen = false;
      this.message = t("admin.integrationTokens.mintDone",);
    },

    async copyMintedToken() {
      if (!this.mintedToken) { return; }
      try {
        await navigator.clipboard.writeText(this.mintedToken,);
        this.message = t("admin.integrationTokens.copied",);
      } catch {
        this.error = t("admin.integrationTokens.copyFailed",);
      }
    },

    beginRevoke(token: IntegrationTokenRow,) {
      this.revokeTarget = token;
      this.error = "";
      this.message = "";
      focusSoon("[data-testid='it-revoke-confirm']",);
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
          `/api/v1/admin/integration-tokens/${encodeURIComponent(target.id,)}`,
          { method: "DELETE", headers: { Accept: "application/json", }, },
        );

        if (!res.ok) {
          this.error = await refusalText(res, "admin.integrationTokens.revokeFailed",);
          return;
        }

        this.revokeTarget = null;
        await this.loadTokens();
        this.message = t("admin.integrationTokens.revokeDone",);
      } catch (error) {
        this.error = error instanceof Error ? error.message : t("admin.integrationTokens.revokeFailed",);
      } finally {
        this.revoking = false;
      }
    },

    tokenState(token: IntegrationTokenRow,) {
      if (token.revokedAt) { return "revoked"; }
      if (token.expiresAt && toDate(token.expiresAt,).getTime() <= Date.now()) { return "expired"; }
      return "active";
    },
  };
}

(globalThis as unknown as Record<string, unknown>).adminIntegrationTokens = createAdminIntegrationTokens;

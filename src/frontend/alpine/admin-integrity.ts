// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin integrity / safe-mode panel state (System tab, W01).
 *
 * Talks to the shipped routes in src/routes/admin/integrity.ts:
 *   GET  /api/v1/admin/integrity/status  — verdict + safe-mode state
 *   POST /api/v1/admin/integrity/recover — { acknowledged: true }; re-runs
 *        the live check and clears safe mode only on a passing verdict
 *        (409 while integrity still fails).
 *
 * The loader runs from the panel heading x-init (post-proxy), never
 * from factory evaluation. Recovery is only ever sent when the loaded
 * status shows safe mode active, and never automatically.
 */
import { safeResponseJson, } from "../../utils";
import { errorFromResponse, } from "./errors";
import { t, } from "./i18n";
import { jsonBody, } from "./json";

/** Live integrity snapshot from GET /api/v1/admin/integrity/status. */
export interface IntegrityStatus {
  verdict: string;
  detail: string | null;
  checkedAt: string | null;
  uncleanShutdown: boolean;
  safeMode: boolean;
  safeModeReason: string | null;
}

/** Alpine component state for the integrity panel. */
export interface AdminIntegrityState {
  status: IntegrityStatus | null;
  loading: boolean;
  busy: boolean;
  error: string;
  message: string;
  loadStatus(): Promise<void>;
  acknowledgeRecovery(): Promise<void>;
}

/**
 * Build a fresh integrity panel state. Registered globally so the panel
 * partial can use x-data="adminIntegrity()".
 * @returns {AdminIntegrityState}
 */
export function createAdminIntegrity(): AdminIntegrityState {
  return {
    status: null,
    loading: false,
    busy: false,
    error: "",
    message: "",

    async loadStatus() {
      if (this.loading) { return; }
      this.loading = true;
      this.error = "";
      try {
        const res = await apiFetch("/api/v1/admin/integrity/status", {
          headers: { Accept: "application/json", },
          allowNon2xx: true,
        },);

        if (!res.ok) {
          this.error = await errorFromResponse(res, "admin.integrity.loadFailed",);
          return;
        }

        const body = (await safeResponseJson(res,)) as IntegrityStatus | null;
        if (body === null) { throw new Error("Malformed JSON response",); }
        this.status = body;
      } catch {
        this.error = t("admin.integrity.loadFailed",);
      } finally {
        this.loading = false;
      }
    },

    async acknowledgeRecovery() {
      if (this.busy || this.status?.safeMode !== true) { return; }
      this.busy = true;
      this.error = "";
      this.message = "";
      try {
        const res = await apiFetch("/api/v1/admin/integrity/recover", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: jsonBody({ acknowledged: true, },),
          allowNon2xx: true,
        },);

        if (!res.ok) {
          this.error = await errorFromResponse(res, "admin.integrity.recoverFailed",);
          return;
        }

        await this.loadStatus();
        this.message = t("admin.integrity.recovered",);
      } catch {
        this.error = t("admin.integrity.recoverFailed",);
      } finally {
        this.busy = false;
      }
    },
  };
}

(globalThis as unknown as Record<string, unknown>).adminIntegrity = createAdminIntegrity;

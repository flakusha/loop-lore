// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Retired-owner sweep panel state (System tab, W09).
 *
 * Talks to POST /api/v1/admin/instances/sweep-owner
 * (src/routes/admin/owner-sweep.ts): a dry run previews per-store
 * counts for one exact slug; applying requires an explicit confirmation
 * and posts the same slug with dryRun:false. Rejections answer HTTP
 * 400/409 with an ok:false body, so responses are read with
 * allowNon2xx and the rejection is parsed from the body — transport
 * failures (thrown by apiFetch) are the catch path instead.
 */
import { t, } from "./i18n";
import { jsonBody, jsonParseOr, } from "./json";

/** Per-store in-flight row counts from the sweep route. */
export interface OwnerSweepCounts {
  generation_attempts: number;
  request_results: number;
  scenario_fragments: number;
  generation_jobs: number;
  background_jobs: number;
  harness_queue_turns: number;
}

/** Successful sweep response (preview or applied). */
export interface OwnerSweepResult {
  ok: true;
  applied: boolean;
  targetSlug: string;
  counts: OwnerSweepCounts;
}

/** Rejection response body (HTTP 400/409). */
interface OwnerSweepRejection {
  ok: false;
  rejection: "invalid_slug" | "own_slug";
  message: string;
}

/** Alpine component state for the owner-sweep panel. */
export interface AdminOwnerSweepState {
  slug: string;
  previewing: boolean;
  applying: boolean;
  confirmOpen: boolean;
  result: OwnerSweepResult | null;
  error: string;
  message: string;
  $refs?: { confirmApply?: HTMLButtonElement };
  $nextTick?: (cb: () => void,) => void;
  previewSweep(): Promise<void>;
  openConfirm(): void;
  cancelConfirm(): void;
  applySweep(): Promise<void>;
}

const SWEEP_URL = "/api/v1/admin/instances/sweep-owner";

function rejectionError(body: OwnerSweepRejection,): string {
  return t(
    body.rejection === "own_slug" ? "admin.ownerSweep.rejectionOwn" : "admin.ownerSweep.rejectionInvalid",
  );
}

/**
 * Build a fresh owner-sweep panel state. Registered globally so the
 * panel partial can use x-data="adminOwnerSweep()".
 * @returns {AdminOwnerSweepState}
 */
export function createAdminOwnerSweep(): AdminOwnerSweepState {
  return {
    slug: "",
    previewing: false,
    applying: false,
    confirmOpen: false,
    result: null,
    error: "",
    message: "",

    async previewSweep() {
      if (this.previewing) { return; }
      const ownerSlug = this.slug.trim();
      if (ownerSlug === "") {
        this.error = t("admin.ownerSweep.slugRequired",);
        return;
      }

      this.previewing = true;
      this.error = "";
      this.message = "";
      this.confirmOpen = false;
      try {
        const res = await apiFetch(SWEEP_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: jsonBody({ ownerSlug, dryRun: true, },),
          allowNon2xx: true,
        },);

        const body = jsonParseOr<
          OwnerSweepResult | OwnerSweepRejection | { ok?: undefined; message?: string; error?: string } | null
        >(
          await res.text(),
          null,
        );

        if (body !== null && body.ok === false) {
          this.result = null;
          this.error = rejectionError(body as OwnerSweepRejection,);
          return;
        }

        if (!res.ok || body === null || body.ok !== true) {
          const errBody = body as { ok?: undefined; message?: string; error?: string } | null;
          this.error = errBody?.message ?? errBody?.error ?? t("admin.ownerSweep.previewFailed",);
          return;
        }

        this.result = body;
      } catch {
        this.error = t("admin.ownerSweep.previewFailed",);
      } finally {
        this.previewing = false;
      }
    },

    openConfirm() {
      if (this.result === null || this.result.applied) { return; }
      this.confirmOpen = true;
      const focus = (): void => {
        try {
          this.$refs?.confirmApply?.focus();
        } catch {
          // Focus is best-effort; the modal stays operable without it.
        }
      };

      if (this.$nextTick) { this.$nextTick(focus,); }
      else { queueMicrotask(focus,); }
    },

    cancelConfirm() {
      this.confirmOpen = false;
    },

    async applySweep() {
      if (this.applying || !this.confirmOpen || this.result === null || this.result.applied) { return; }
      const ownerSlug = this.result.targetSlug;
      this.applying = true;
      this.error = "";
      this.message = "";
      try {
        const res = await apiFetch(SWEEP_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: jsonBody({ ownerSlug, dryRun: false, },),
          allowNon2xx: true,
        },);

        const body = jsonParseOr<
          OwnerSweepResult | OwnerSweepRejection | { ok?: undefined; message?: string; error?: string } | null
        >(
          await res.text(),
          null,
        );

        if (body !== null && body.ok === false) {
          this.confirmOpen = false;
          this.result = null;
          this.error = rejectionError(body as OwnerSweepRejection,);
          return;
        }

        if (!res.ok || body === null || body.ok !== true) {
          const errBody = body as { ok?: undefined; message?: string; error?: string } | null;
          this.error = errBody?.message ?? errBody?.error ?? t("admin.ownerSweep.applyFailed",);
          return;
        }

        this.result = body;
        this.confirmOpen = false;
        this.message = t("admin.ownerSweep.applyDone",);
      } catch {
        this.error = t("admin.ownerSweep.applyFailed",);
      } finally {
        this.applying = false;
      }
    },
  };
}

(globalThis as unknown as Record<string, unknown>).adminOwnerSweep = createAdminOwnerSweep;

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 411
// Cohesive account-settings Alpine root; profile/security form state and API calls belong to one panel.

/**
 * Account self-service — Alpine factories for the settings Account tab
 * (`accountPanel`, standalone x-data like sessionsPanel) and the login
 * page recovery forms (`authRecovery`).
 *
 * Secrets (codes, passwords, TOTP secret, recovery codes) live only in
 * component memory — never localStorage/console — and are cleared on
 * confirm / acknowledge / destroy.
 */

import { safeResponseJson, } from "../../../utils";
import { getThrownErrorMessage, } from "../../fe-fetch";
import { apiFetch, } from "../htmx";
import { t, } from "../i18n";
import { jsonBody, } from "../json";
import { log as rootLog, } from "../logger";

const log = rootLog.child({ module: "settings-account", },);
const BASE = "/api/v1/auth";

/** Wire shape of one factor row — GET /auth/factors (never secrets). */
export interface AuthFactor {
  factorId: string;
  kind: string;
  target: string | null;
  verifiedAt: number | null;
  createdAt: number;
}

export type EnrollKind = "email" | "messenger-matrix" | "messenger-im";

type ApiFetch = typeof apiFetch;

function requestFn(): ApiFetch {
  const g = globalThis as { apiFetch?: ApiFetch };
  return g.apiFetch ?? apiFetch;
}

async function postJson(url: string, body: unknown,): Promise<unknown> {
  const res = await requestFn()(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", },
    body: jsonBody(body,),
  },);

  return safeResponseJson(res,);
}

function asRecord(v: unknown,): Record<string, unknown> {
  return v !== null && typeof v === "object" ? v as Record<string, unknown> : {};
}

function str(v: unknown,): string {
  return typeof v === "string" ? v : "";
}

/** Public surface of the settings Account tab component. */
export interface AccountPanelState {
  factors: AuthFactor[];
  loading: boolean;
  error: string | null;
  notice: string | null;
  enrollKind: EnrollKind;
  enrollTarget: string;
  pendingFactorId: string | null;
  pendingChallengeId: string | null;
  enrollCode: string;
  totpFactorId: string | null;
  totpSecret: string;
  totpUri: string;
  totpCode: string;
  recoveryCodes: string[];
  disableFactorId: string | null;
  disableCode: string;
  currentPassword: string;
  newPassword: string;
  emailVerifyAddress: string;
  currentEmail: string;
  newEmail: string;
  emailChangeToken: string;
  emailChangePending: boolean;
  init: () => Promise<void>;
  load: () => Promise<void>;
  enrollDelivery: () => Promise<void>;
  verifyDelivery: () => Promise<void>;
  enrollTotp: () => Promise<void>;
  confirmTotp: () => Promise<void>;
  acknowledgeRecoveryCodes: () => void;
  disableTotp: () => Promise<void>;
  deleteFactor: (factorId: string,) => Promise<void>;
  changePassword: () => Promise<void>;
  requestEmailVerify: () => Promise<void>;
  requestEmailChange: () => Promise<void>;
  confirmEmailChange: () => Promise<void>;
  clearSensitive: () => void;
  destroy: () => void;
}

export function accountPanel(): AccountPanelState {
  return {
    factors: [],
    loading: false,
    error: null,
    notice: null,
    enrollKind: "email",
    enrollTarget: "",
    pendingFactorId: null,
    pendingChallengeId: null,
    enrollCode: "",
    totpFactorId: null,
    totpSecret: "",
    totpUri: "",
    totpCode: "",
    recoveryCodes: [],
    disableFactorId: null,
    disableCode: "",
    currentPassword: "",
    newPassword: "",
    emailVerifyAddress: "",
    currentEmail: "",
    newEmail: "",
    emailChangeToken: "",
    emailChangePending: false,

    async init() {
      // Best-effort: /auth/me may not carry email; omit the display then.
      let role = "";
      try {
        const res = await requestFn()(`${BASE}/me`, { headers: { Accept: "application/json", }, },);
        const body = asRecord(await safeResponseJson(res,),);
        this.currentEmail = str(body.email,);
        role = str(body.role,);
      } catch {
        this.currentEmail = "";
      }

      // Solo identity has no session; MFA endpoints reject it with 401.
      if (role !== "solo") { await this.load(); }
    },

    async load() {
      this.loading = true;
      try {
        const res = await requestFn()(`${BASE}/factors`, { headers: { Accept: "application/json", }, },);
        const body = asRecord(await safeResponseJson(res,),);
        const rows = Array.isArray(body.factors,) ? body.factors : [];
        this.factors = rows.filter((r,): r is AuthFactor => r !== null && typeof r === "object") as AuthFactor[];
      } catch (error) {
        log.warn("factor list fetch failed", { error: String(error,), },);
        this.error = getThrownErrorMessage(error, "",) ||
          (t("account.loadFailed",) || "Failed to load account security settings.");
      } finally {
        this.loading = false;
      }
    },

    /** Create a delivery factor, then issue its enroll challenge. */
    async enrollDelivery() {
      this.error = null;
      this.notice = null;
      try {
        const target = this.enrollTarget.trim();
        if (!target) { throw new Error(t("account.targetRequired",) || "Enter a destination first.",); }
        const created = asRecord(await postJson(`${BASE}/factors`, { kind: this.enrollKind, target, },),);
        const factorId = str(created.factorId,);
        if (!factorId) { throw new Error(t("account.enrollFailed",) || "Failed to start enrollment.",); }
        const channel = this.enrollKind === "email" ? "email" : "messenger";
        const challenge = asRecord(
          await postJson(`${BASE}/factors/challenge`, {
            factorId,
            channel,
            destination: target,
            purpose: "enroll",
          },),
        );

        this.pendingFactorId = factorId;
        this.pendingChallengeId = str(challenge.challengeId,) || null;
        if (!this.pendingChallengeId) { throw new Error(t("account.enrollFailed",) || "Failed to start enrollment.",); }
      } catch (error) {
        log.warn("delivery enroll failed", { error: String(error,), },);
        this.error = getThrownErrorMessage(error, "",) || (t("account.enrollFailed",) || "Failed to start enrollment.");
      }
    },

    async verifyDelivery() {
      this.error = null;
      this.notice = null;
      try {
        if (!this.pendingChallengeId) { throw new Error(t("account.enrollFailed",) || "Failed to start enrollment.",); }
        await postJson(`${BASE}/factors/verify`, {
          challengeId: this.pendingChallengeId,
          code: this.enrollCode.trim(),
          purpose: "enroll",
        },);

        this.pendingFactorId = null;
        this.pendingChallengeId = null;
        this.enrollCode = "";
        this.enrollTarget = "";
        this.notice = t("account.enrollVerified",) || "Factor verified.";
        await this.load();
      } catch (error) {
        log.warn("delivery verify failed", { error: String(error,), },);
        this.error = getThrownErrorMessage(error, "",) || (t("account.verifyFailed",) || "Verification failed.");
      }
    },

    /** Mint a TOTP factor; secret/URI shown once as text (no QR dep). */
    async enrollTotp() {
      this.error = null;
      this.notice = null;
      try {
        const body = asRecord(await postJson(`${BASE}/factors/totp/enroll`, {},),);
        this.totpFactorId = str(body.factorId,) || null;
        this.totpSecret = str(body.secret,);
        this.totpUri = str(body.otpauthUri,);
        if (!this.totpFactorId) {
          throw new Error(t("account.totpEnrollFailed",) || "Failed to start authenticator enrollment.",);
        }
      } catch (error) {
        log.warn("totp enroll failed", { error: String(error,), },);
        this.error = getThrownErrorMessage(error, "",) ||
          (t("account.totpEnrollFailed",) || "Failed to start authenticator enrollment.");
      }
    },

    async confirmTotp() {
      this.error = null;
      this.notice = null;
      try {
        if (!this.totpFactorId) {
          throw new Error(t("account.totpEnrollFailed",) || "Failed to start authenticator enrollment.",);
        }

        const body = asRecord(
          await postJson(`${BASE}/factors/totp/confirm`, {
            factorId: this.totpFactorId,
            code: this.totpCode.trim(),
          },),
        );

        const codes = Array.isArray(body.recoveryCodes,)
          ? body.recoveryCodes.filter((c,): c is string => typeof c === "string")
          : [];

        // Secret material is single-use: drop it before showing recovery codes.
        this.totpSecret = "";
        this.totpUri = "";
        this.totpCode = "";
        this.totpFactorId = null;
        this.recoveryCodes = codes;
        await this.load();
      } catch (error) {
        log.warn("totp confirm failed", { error: String(error,), },);
        this.error = getThrownErrorMessage(error, "",) ||
          (t("account.totpConfirmFailed",) || "Authenticator confirmation failed.");
      }
    },

    acknowledgeRecoveryCodes() {
      this.recoveryCodes = [];
      this.notice = t("account.recoveryAcknowledged",) || "Recovery codes acknowledged.";
    },

    async disableTotp() {
      this.error = null;
      this.notice = null;
      try {
        if (!this.disableFactorId) { return; }
        await postJson(`${BASE}/factors/totp/verify`, {
          factorId: this.disableFactorId,
          code: this.disableCode.trim(),
          purpose: "disable",
        },);

        this.disableFactorId = null;
        this.disableCode = "";
        this.notice = t("account.totpDisabled",) || "Authenticator disabled.";
        await this.load();
      } catch (error) {
        log.warn("totp disable failed", { error: String(error,), },);
        this.error = getThrownErrorMessage(error, "",) ||
          (t("account.totpDisableFailed",) || "Failed to disable authenticator.");
      }
    },

    async deleteFactor(factorId: string,) {
      this.error = null;
      this.notice = null;
      try {
        await requestFn()(`${BASE}/factors/${encodeURIComponent(factorId,)}`, { method: "DELETE", },);
        this.factors = this.factors.filter((f,) => f.factorId !== factorId);
      } catch (error) {
        log.warn("factor delete failed", { error: String(error,), },);
        this.error = getThrownErrorMessage(error, "",) || (t("account.deleteFailed",) || "Failed to remove factor.");
      }
    },

    /** Revokes other sessions server-side; this session stays signed in. */
    async changePassword() {
      this.error = null;
      this.notice = null;
      try {
        await postJson(`${BASE}/password/change`, {
          currentPassword: this.currentPassword,
          newPassword: this.newPassword,
        },);

        this.currentPassword = "";
        this.newPassword = "";
        this.notice = t("account.passwordChanged",) || "Password changed. Other sessions were revoked.";
      } catch (error) {
        log.warn("password change failed", { error: String(error,), },);
        this.error = getThrownErrorMessage(error, "",) ||
          (t("account.passwordChangeFailed",) || "Password change failed.");
      }
    },

    async requestEmailVerify() {
      this.error = null;
      this.notice = null;
      try {
        const email = this.emailVerifyAddress.trim();
        if (!email) { throw new Error(t("account.targetRequired",) || "Enter a destination first.",); }
        await postJson(`${BASE}/email/verify/request`, { email, },);
        this.notice = t("account.emailVerifyRequested",) ||
          "If that address can receive mail, a verification code is on its way.";
      } catch (error) {
        log.warn("email verify request failed", { error: String(error,), },);
        this.error = getThrownErrorMessage(error, "",) ||
          (t("account.emailVerifyFailed",) || "Failed to request email verification.");
      }
    },

    async requestEmailChange() {
      this.error = null;
      this.notice = null;
      try {
        const newEmail = this.newEmail.trim();
        if (!newEmail) { throw new Error(t("account.targetRequired",) || "Enter a destination first.",); }
        this.newEmail = newEmail;
        await postJson(`${BASE}/email/change/request`, { newEmail, },);
        this.emailChangePending = true;
        this.notice = t("account.emailChangeRequested",) ||
          "If the new address can receive mail, a confirmation code is on its way.";
      } catch (error) {
        log.warn("email change request failed", { error: String(error,), },);
        const status = error !== null && typeof error === "object" && "status" in error ? error.status : undefined;
        if (status === 409) {
          this.notice = t("account.emailChangeDuplicate",) || "That email address is already in use.";
        } else {
          this.error = getThrownErrorMessage(error, "",) ||
            (t("account.emailChangeFailed",) || "Failed to change email address.");
        }
      }
    },

    async confirmEmailChange() {
      this.error = null;
      this.notice = null;
      try {
        const token = this.emailChangeToken.trim();
        if (!token) { throw new Error(t("account.emailChangeFailed",) || "Failed to change email address.",); }
        await postJson(`${BASE}/email/change/confirm`, { token, },);
        this.currentEmail = this.newEmail.trim();
        this.emailChangeToken = "";
        this.newEmail = "";
        this.emailChangePending = false;
        this.notice = t("account.emailChanged",) || "Email address changed.";
      } catch (error) {
        log.warn("email change confirm failed", { error: String(error,), },);
        this.error = getThrownErrorMessage(error, "",) ||
          (t("account.emailChangeFailed",) || "Failed to change email address.");
      }
    },

    clearSensitive() {
      this.enrollCode = "";
      this.totpSecret = "";
      this.totpUri = "";
      this.totpCode = "";
      this.recoveryCodes = [];
      this.disableCode = "";
      this.currentPassword = "";
      this.newPassword = "";
      this.emailChangeToken = "";
    },

    destroy() {
      this.clearSensitive();
    },
  };
}

/** Public surface of the login-page recovery forms component. */
export interface AuthRecoveryState {
  forgotEmail: string;
  resetToken: string;
  resetPassword: string;
  emailToken: string;
  error: string | null;
  notice: string | null;
  forgot: () => Promise<void>;
  reset: () => Promise<void>;
  verifyEmail: () => Promise<void>;
  destroy: () => void;
}

export function authRecovery(): AuthRecoveryState {
  return {
    forgotEmail: "",
    resetToken: "",
    resetPassword: "",
    emailToken: "",
    error: null,
    notice: null,

    /** Anti-enumeration: same copy whether or not the account exists. */
    async forgot() {
      this.error = null;
      this.notice = null;
      try {
        await postJson(`${BASE}/password/forgot`, { email: this.forgotEmail.trim(), },);
      } catch (error) {
        log.warn("password forgot failed", { error: String(error,), },);
      }

      this.notice = t("auth.forgotSent",) || "If an account exists for that email, a reset link is on its way.";
    },

    /** Reset revokes ALL sessions server-side — the panel warns before submit. */
    async reset() {
      this.error = null;
      this.notice = null;
      try {
        await postJson(`${BASE}/password/reset`, {
          token: this.resetToken.trim(),
          password: this.resetPassword,
        },);

        this.resetToken = "";
        this.resetPassword = "";
        this.notice = t("auth.resetDone",) || "Password reset. Sign in with the new password.";
      } catch (error) {
        log.warn("password reset failed", { error: String(error,), },);
        this.error = getThrownErrorMessage(error, "",) || (t("auth.resetFailed",) || "Password reset failed.");
      }
    },

    async verifyEmail() {
      this.error = null;
      this.notice = null;
      try {
        await postJson(`${BASE}/email/verify`, { token: this.emailToken.trim(), },);
        this.emailToken = "";
        this.notice = t("auth.emailVerified",) || "Email verified.";
      } catch (error) {
        log.warn("email verify failed", { error: String(error,), },);
        this.error = getThrownErrorMessage(error, "",) ||
          (t("auth.emailVerifyFailed",) || "Email verification failed.");
      }
    },

    destroy() {
      this.resetToken = "";
      this.resetPassword = "";
      this.emailToken = "";
    },
  };
}

const globalScope = globalThis as unknown as Record<string, unknown>;
globalScope.accountPanel = accountPanel;
globalScope.authRecovery = authRecovery;

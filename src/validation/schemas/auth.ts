// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Login route validation schema.
 */

import { t, } from "elysia";

// ── Login ──────────────────────────────────────────────────

/** Longest username/password accepted before hashing (argon2 cost grows with input). */
export const MAX_CREDENTIAL_LENGTH = 256;

export const LoginBody = t.Object({
  username: t.String({ minLength: 1, maxLength: MAX_CREDENTIAL_LENGTH, },),
  password: t.String({ minLength: 1, maxLength: MAX_CREDENTIAL_LENGTH, },),
},);

// ── MFA factor issue ─────────────────────────────────────────

export const IssueChallengeBody = t.Object({
  factorId: t.String({ minLength: 1, maxLength: 255, },),
  channel: t.Union([
    t.Literal("email",),
    t.Literal("messenger",),
  ],),
  destination: t.String({ minLength: 1, maxLength: 320, },),
  purpose: t.Union([
    t.Literal("login",),
    t.Literal("stepup",),
    t.Literal("enroll",),
    t.Literal("address-change",),
    t.Literal("unlock",),
    t.Literal("disable",),
  ],),
},);

// ── MFA factor verify ────────────────────────────────────────

export const VerifyFactorBody = t.Object({
  challengeId: t.String({ minLength: 1, maxLength: 255, },),
  code: t.String({ minLength: 1, maxLength: 64, },),
  purpose: t.Union([
    t.Literal("login",),
    t.Literal("stepup",),
    t.Literal("enroll",),
    t.Literal("address-change",),
    t.Literal("unlock",),
    t.Literal("disable",),
  ],),
},);

// ── MFA TOTP factor ──────────────────────────────────────────

/** Enroll body for `POST /auth/factors/totp/enroll` — no destination; the secret is generated server-side. */
export const TotpEnrollBody = t.Object({},);

/** Confirm body for `POST /auth/factors/totp/confirm` — first authenticator code. */
export const TotpConfirmBody = t.Object({
  factorId: t.String({ minLength: 1, maxLength: 255, },),
  code: t.String({ minLength: 1, maxLength: 64, },),
},);

/** Verify/disable body for `POST /auth/factors/totp/verify` — TOTP or recovery code. */
export const TotpVerifyBody = t.Object({
  factorId: t.String({ minLength: 1, maxLength: 255, },),
  code: t.String({ minLength: 1, maxLength: 64, },),
  purpose: t.Union([
    t.Literal("login",),
    t.Literal("stepup",),
    t.Literal("disable",),
  ],),
},);

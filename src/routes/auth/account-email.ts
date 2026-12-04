// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unauthenticated account email verification and self-service password reset.
 * Unknown addresses, expired tokens and already-used tokens all get the same
 * generic answer, so no endpoint can enumerate accounts.
 */
import type { Kysely, } from "kysely";
import { hashPassword, } from "../../auth/password";
import type { DB, } from "../../db/schema";
import type { TranslatorFn, } from "../../i18n/types";
import type { MessageBridge, } from "../../integrations/bridge";
import type { RateLimiter, } from "../../middleware/rate-limit";
import { HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { sendAccountMail, } from "./account-mail";
import {
  type AccountTokenPurpose,
  AccountTokenPurpose as Purposes,
  consumeAccountToken,
  findAccountToken,
  isAccountToken,
  issueAccountToken,
} from "./account-tokens";
import { rateLimitResponse, } from "./shared";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** @param value - raw address from a request. @returns Normalized address, or null when invalid. */
export function normalizeAccountEmail(value: string,): string | null {
  const email = value.trim().toLowerCase();
  return email.length <= 320 && EMAIL_PATTERN.test(email,) ? email : null;
}

/** Options shared by the unauthenticated code-issue endpoints. */
export interface AccountCodeRequestOptions {
  request: Request;
  database: Kysely<DB>;
  bridge: MessageBridge | undefined;
  email: string;
  ip: string;
  limiter: RateLimiter;
  purpose: AccountTokenPurpose;
  now?: () => number;
  t?: TranslatorFn;
}

/**
 * Issue and deliver a verification/reset token. The response never depends on
 * whether the address exists; delivery failures fail closed with a generic 503.
 * @throws {Error} When the token insert or delivery lookup fails.
 * @param options Request, database, bridge, address, limiter, purpose and clock.
 * @returns 200 for every accepted request, 400/429/503 for malformed/throttled/failed ones.
 */
export async function handleAccountCodeRequest(options: AccountCodeRequestOptions,): Promise<Response> {
  const { request, database, bridge, ip, limiter, purpose, now = Date.now, t, } = options;
  const email = normalizeAccountEmail(options.email,);
  if (!email) {
    limiter.refund(ip,);
    return jsonError({ message: "Enter a valid email address", status: HttpStatus.BadRequest, t, },);
  }

  const limit = limiter.peek(ip,);
  if (!limit.allowed) {
    return rateLimitResponse({ request, limit, t, fallbackMessage: "Too many requests — try again shortly", },);
  }

  limiter.record(ip,);

  if (!bridge) {
    limiter.refund(ip,);
    return jsonError({ message: "Email delivery is not configured", status: HttpStatus.ServiceUnavailable, t, },);
  }

  const user = await database
    .selectFrom("users",)
    .select("id",)
    .where("email", "=", email,)
    .executeTakeFirst();

  if (user) {
    const token = await issueAccountToken({ database, userId: user.id, purpose, now, },);
    const subject = purpose === Purposes.VerifyEmail
      ? "Verify your loop-lore email"
      : "Reset your loop-lore password";

    const sent = await sendAccountMail({
      database,
      bridge,
      to: email,
      subject,
      body: `${subject}: ${token}\nThis code expires in 30 minutes. If you did not request it, ignore this message.`,
      now,
    },);

    if (!sent.ok) {
      limiter.refund(ip,);
      return jsonError({
        message: "Email delivery failed — try again shortly",
        status: HttpStatus.ServiceUnavailable,
        t,
      },);
    }
  }

  return jsonResponse({ ok: true, },);
}

/** Options for token-consuming endpoints. */
export interface AccountTokenRequestOptions {
  request: Request;
  database: Kysely<DB>;
  token: string;
  ip: string;
  limiter: RateLimiter;
  now?: () => number;
  t?: TranslatorFn;
}

/**
 * Mark an address verified with a single-use token.
 * @throws {Error} When DB access fails.
 * @param options Request, database, token, limiter and clock.
 * @returns 200 on success, 400 for an unusable token, 429 when throttled.
 */
export async function handleVerifyEmail(options: AccountTokenRequestOptions,): Promise<Response> {
  const { request, database, ip, limiter, now = Date.now, t, } = options;
  const at = now();
  const limit = limiter.peek(ip,);
  if (!limit.allowed) {
    return rateLimitResponse({ request, limit, t, fallbackMessage: "Too many attempts — try again shortly", },);
  }

  limiter.record(ip,);

  const match = await findAccountToken({
    database,
    token: options.token,
    purpose: Purposes.VerifyEmail,
    now: () => at,
  },);

  if (!match) {
    return jsonError({ message: "Invalid or expired code", status: HttpStatus.BadRequest, t, },);
  }

  const consumed = await database.transaction().execute(async (trx,) => {
    if (!(await consumeAccountToken({ database: trx, tokenId: match.id, now: () => at, },))) { return false; }
    await trx
      .updateTable("users",)
      .set({ email_verified_at: at, },)
      .where("id", "=", match.user_id,)
      .execute();

    return true;
  },);

  return consumed
    ? jsonResponse({ ok: true, },)
    : jsonError({ message: "Invalid or expired code", status: HttpStatus.BadRequest, t, },);
}

/** Options for {@link handlePasswordReset}. */
export interface PasswordResetOptions extends AccountTokenRequestOptions {
  password: string;
}

/**
 * Replace a password with a single-use token and revoke every session.
 * @throws {Error} When DB access or password hashing fails.
 * @param options Request, database, token, new password, limiter and clock.
 * @returns 200 on success, 400 for an unusable token/short password, 429 when throttled.
 */
export async function handlePasswordReset(options: PasswordResetOptions,): Promise<Response> {
  const { request, database, ip, limiter, now = Date.now, t, } = options;
  const limit = limiter.peek(ip,);
  if (!limit.allowed) {
    return rateLimitResponse({ request, limit, t, fallbackMessage: "Too many attempts — try again shortly", },);
  }

  limiter.record(ip,);

  const invalid = () =>
    jsonError({
      message: "Invalid or expired code",
      status: HttpStatus.BadRequest,
      t,
    },);

  if (!isAccountToken(options.token,) || options.password.length < 6) { return invalid(); }

  const at = now();
  const match = await findAccountToken({
    database,
    token: options.token,
    purpose: Purposes.ResetPassword,
    now: () => at,
  },);

  if (!match) { return invalid(); }

  // Argon2 runs before the transaction so it never holds the SQLite write lock.
  const secretHash = await hashPassword(options.password,);
  const consumed = await database.transaction().execute(async (trx,) => {
    if (!(await consumeAccountToken({ database: trx, tokenId: match.id, now: () => at, },))) { return false; }
    await trx
      .updateTable("users",)
      .set({ secret_hash: secretHash, },)
      .where("id", "=", match.user_id,)
      .execute();

    await trx
      .deleteFrom("sessions",)
      .where("user_id", "=", match.user_id,)
      .execute();

    return true;
  },);

  return consumed ? jsonResponse({ ok: true, },) : invalid();
}

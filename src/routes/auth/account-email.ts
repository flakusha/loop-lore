// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 311
// Cohesive account-email verification, reset and email-change route handlers; they share token issuance/consumption and generic anti-enumeration responses.

/**
 * Unauthenticated account email verification and self-service password reset.
 * Unknown addresses, expired tokens and already-used tokens all get the same
 * generic answer, so no endpoint can enumerate accounts.
 */
import type { Kysely, } from "kysely";
import { hashPassword, } from "../../auth/password";
import { FactorKind, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import type { TranslatorFn, } from "../../i18n/types";
import type { MessageBridge, } from "../../integrations/bridge";
import type { RateLimiter, } from "../../middleware/rate-limit";
import { HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { deliverAccountCode, } from "./account-delivery";
import {
  type AccountChannel,
  AccountChannel as Channels,
  type AccountTokenPurpose,
  AccountTokenPurpose as Purposes,
  consumeAccountToken,
  findAccountToken,
  isAccountToken,
  issueAccountToken,
  normalizeAccountChannel,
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
  channel?: AccountChannel;
  destination?: string;
  ip: string;
  limiter: RateLimiter;
  purpose: AccountTokenPurpose;
  now?: () => number;
  t?: TranslatorFn;
}

/**
 * Issue and deliver a verification/reset token over any channel. The account
 * is identified by its email. Email codes go to the registered address; a
 * non-email code is bound to a verified enrolled factor target (matrix ->
 * messenger-matrix, telegram -> messenger-im) matching the caller-supplied
 * destination, and is delivered to that enrolled target — never to a
 * caller-chosen handle. Channels with no factor kind (other) cannot be
 * bound and fail closed. Consuming a code never requires the email. The
 * response never depends on whether the address exists (unknown addresses
 * still answer 200); binding/delivery failures fail closed with a generic 503.
 * @throws {Error} When the token insert or delivery lookup fails.
 * @param options Request, database, bridge, address, channel, limiter, purpose and clock.
 * @returns 200 for every accepted request, 400/429/503 for malformed/throttled/failed ones.
 */
export async function handleAccountCodeRequest(options: AccountCodeRequestOptions,): Promise<Response> {
  const { request, database, bridge, ip, limiter, purpose, now = Date.now, t, } = options;
  const email = normalizeAccountEmail(options.email,);
  if (!email) {
    limiter.refund(ip,);
    return jsonError({ message: "Enter a valid email address", status: HttpStatus.BadRequest, t, },);
  }

  const channel = options.channel ?? Channels.Email;
  if (normalizeAccountChannel(channel,) === null) {
    limiter.refund(ip,);
    return jsonError({ message: "Unknown delivery channel", status: HttpStatus.BadRequest, t, },);
  }

  const destination = channel === Channels.Email ? email : (options.destination ?? "").trim();
  if (channel !== Channels.Email && (destination.length === 0 || destination.length > 320)) {
    limiter.refund(ip,);
    return jsonError({
      message: `Enter a destination handle for ${channel} delivery`,
      status: HttpStatus.BadRequest,
      t,
    },);
  }

  const limit = limiter.peek(ip,);
  if (!limit.allowed) {
    return rateLimitResponse({ request, limit, t, fallbackMessage: "Too many requests — try again shortly", },);
  }

  limiter.record(ip,);

  if (!bridge) {
    limiter.refund(ip,);
    return jsonError({ message: "Code delivery is not configured", status: HttpStatus.ServiceUnavailable, t, },);
  }

  const user = await database
    .selectFrom("users",)
    .select("id",)
    .where("email", "=", email,)
    .executeTakeFirst();

  if (user) {
    // Bind non-email delivery to a verified enrolled factor target, mirroring
    // handleIssueChallenge: the caller-supplied destination must equal the
    // enrolled target and delivery goes to the stored target, so knowing a
    // victim email can never redirect a reset/verify code to an attacker
    // handle. No matching verified factor (or a channel with no factor kind)
    // fails closed without issuing a token.
    let deliveryTo = destination;
    if (channel !== Channels.Email) {
      const kind = channel === Channels.Matrix
        ? FactorKind.MessengerMatrix
        : channel === Channels.Telegram
        ? FactorKind.MessengerIm
        : null;

      const rows = kind === null
        ? []
        : await database
          .selectFrom("auth_factors",)
          .select("target",)
          .where("user_id", "=", user.id,)
          .where("kind", "=", kind,)
          .where("verified_at", "is not", null,)
          .where("target", "is not", null,)
          .execute();

      const normalize = (value: string,): string => value.trim().toLowerCase();
      const enrolled = rows
        .map((row,) => row.target)
        .find((target,) => target !== null && normalize(target,) === normalize(destination,));

      if (enrolled === undefined || enrolled === null) {
        limiter.refund(ip,);
        return jsonError({
          message: "Code delivery failed — try again shortly",
          status: HttpStatus.ServiceUnavailable,
          t,
        },);
      }

      deliveryTo = enrolled;
    }

    const token = await issueAccountToken({ database, userId: user.id, purpose, channel, now, },);
    const subject = purpose === Purposes.VerifyEmail
      ? "Verify your loop-lore email"
      : "Reset your loop-lore password";

    const sent = await deliverAccountCode({
      database,
      bridge,
      channel,
      to: deliveryTo,
      subject,
      body: `${subject}: ${token}\nThis code expires in 30 minutes. If you did not request it, ignore this message.`,
      now,
    },);

    if (!sent.ok) {
      limiter.refund(ip,);
      return jsonError({
        message: "Code delivery failed — try again shortly",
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

/** Options for {@link handleEmailChangeRequest}. */
export interface EmailChangeRequestOptions {
  database: Kysely<DB>;
  bridge: MessageBridge | undefined;
  userId: string;
  newEmail: string;
  limiter: RateLimiter;
  now?: () => number;
  t?: TranslatorFn;
}

/**
 * Issue a change_email token bound to (userId, newEmail) and deliver it to
 * the NEW address. The current users.email is untouched until confirmation.
 * @throws {Error} When the token insert or delivery lookup fails.
 * @param options Database, bridge, session user, pending address, limiter and clock.
 * @returns 200 {ok:true} when sent, 400 invalid address, 409 when another user holds it, 429 throttled, 503 undeliverable.
 */
export async function handleEmailChangeRequest(options: EmailChangeRequestOptions,): Promise<Response> {
  const { database, bridge, userId, limiter, now = Date.now, t, } = options;

  if (!limiter.consume(`email-change:${userId}`,).allowed) {
    return jsonError({ message: "Too many attempts — try again shortly", status: HttpStatus.TooManyRequests, t, },);
  }

  const email = normalizeAccountEmail(options.newEmail,);
  if (!email) {
    return jsonError({ message: "Enter a valid email address", status: HttpStatus.BadRequest, t, },);
  }

  const holder = await database
    .selectFrom("users",)
    .select("id",)
    .where("email", "=", email,)
    .executeTakeFirst();

  if (holder && holder.id !== userId) {
    return jsonError({ message: "That email address is already in use", status: HttpStatus.Conflict, t, },);
  }

  const token = await issueAccountToken({
    database,
    userId,
    purpose: Purposes.ChangeEmail,
    channel: Channels.Email,
    target: email,
    now,
  },);

  const subject = "Confirm your new loop-lore email";
  const sent = await deliverAccountCode({
    database,
    bridge,
    channel: Channels.Email,
    to: email,
    subject,
    body: `${subject}: ${token}\nThis code expires in 30 minutes. If you did not request it, ignore this message.`,
    now,
  },);

  if (!sent.ok) {
    return jsonError({
      message: "Code delivery failed — try again shortly",
      status: HttpStatus.ServiceUnavailable,
      t,
    },);
  }

  return jsonResponse({ ok: true, },);
}

/** Options for {@link handleEmailChangeConfirm}. */
export interface EmailChangeConfirmOptions {
  database: Kysely<DB>;
  userId: string;
  token: string;
  limiter: RateLimiter;
  now?: () => number;
  t?: TranslatorFn;
}

/**
 * Swap users.email to the token-bound pending address and mark it verified
 * (delivery to that address proves control). Foreign, expired, used and
 * malformed tokens all get the same generic 400, and a foreign token is
 * never consumed.
 * @throws {Error} When DB access fails.
 * @param options Database, session user, token, limiter and clock.
 * @returns 200 on success, 400 for an unusable/foreign token, 409 when the address was claimed meanwhile, 429 throttled.
 */
export async function handleEmailChangeConfirm(options: EmailChangeConfirmOptions,): Promise<Response> {
  const { database, userId, limiter, now = Date.now, t, } = options;

  if (!limiter.consume(`email-change:${userId}`,).allowed) {
    return jsonError({ message: "Too many attempts — try again shortly", status: HttpStatus.TooManyRequests, t, },);
  }

  const invalid = () => jsonError({ message: "Invalid or expired code", status: HttpStatus.BadRequest, t, },);

  if (!isAccountToken(options.token,)) { return invalid(); }

  const at = now();
  const match = await findAccountToken({
    database,
    token: options.token,
    purpose: Purposes.ChangeEmail,
    now: () => at,
  },);

  const target = match?.target ? normalizeAccountEmail(match.target,) : null;
  if (!match || match.user_id !== userId || !target) { return invalid(); }

  const outcome = await database.transaction().execute(async (trx,) => {
    const holder = await trx
      .selectFrom("users",)
      .select("id",)
      .where("email", "=", target,)
      .where("id", "!=", userId,)
      .executeTakeFirst();

    if (holder) { return "conflict" as const; }

    if (!(await consumeAccountToken({ database: trx, tokenId: match.id, now: () => at, },))) {
      return "invalid" as const;
    }

    await trx
      .updateTable("users",)
      .set({ email: target, email_verified_at: at, },)
      .where("id", "=", userId,)
      .execute();

    return "ok" as const;
  },);

  if (outcome === "ok") { return jsonResponse({ ok: true, },); }
  if (outcome === "conflict") {
    return jsonError({ message: "That email address is already in use", status: HttpStatus.Conflict, t, },);
  }

  return invalid();
}

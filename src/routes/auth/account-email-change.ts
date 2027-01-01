// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Self-service email change for authenticated users: request (token issued
 * and delivered to the NEW address) and confirm (address swap + verify).
 * Moved verbatim out of `account-email.ts` so both files stay under the
 * size budget; the shared address normalizer lives here and is re-exported
 * from `account-email.ts` together with the handlers, so no caller changes.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import type { TranslatorFn, } from "../../i18n/types";
import type { MessageBridge, } from "../../integrations/bridge";
import type { RateLimiter, } from "../../middleware/rate-limit";
import { HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { deliverAccountCode, } from "./account-delivery";
import {
  AccountChannel as Channels,
  AccountTokenPurpose as Purposes,
  consumeAccountToken,
  findAccountToken,
  isAccountToken,
  issueAccountToken,
} from "./account-tokens";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** @param value - raw address from a request. @returns Normalized address, or null when invalid. */
export function normalizeAccountEmail(value: string,): string | null {
  const email = value.trim().toLowerCase();
  return email.length <= 320 && EMAIL_PATTERN.test(email,) ? email : null;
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

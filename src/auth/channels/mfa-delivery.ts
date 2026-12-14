// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared MFA challenge delivery flow for code channels (email, messenger).
 * Keeps the rate-limit/issue/send/rollback sequence in one place; channels
 * supply transport-specific send + key + limiter.
 */
import type { Kysely, } from "kysely";
import type { ChallengePurpose, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import type { RateLimiter, } from "../../middleware/rate-limit";
import { fail, issueChallenge, } from "../factors/challenge";
import type { ChallengeResult, IssuedChallenge, } from "../factors/types";

type MfaSendResult = { ok: true } | { ok: false; message: string };

export interface DeliverMfaChallengeOptions {
  database: Kysely<DB>;
  userId: string;
  factorId: string;
  purpose: ChallengePurpose;
  limiter: RateLimiter;
  rateLimitKey: string;
  ttlMs?: number;
  now: () => number;
  send: (options: { issued: IssuedChallenge; body: string; at: number },) => Promise<MfaSendResult>;
  deliveryFailedMessage: (message: string,) => string;
}

/**
 * Reserve per-user budget, issue a challenge, send it, and roll back on
 * delivery failure so a delivered code remains verifiable.
 * @param options Channel-specific transport and limiter options.
 * @returns The issued challenge, or a typed rate-limit/issue/delivery failure.
 */
export async function deliverMfaChallenge(
  options: DeliverMfaChallengeOptions,
): Promise<ChallengeResult<IssuedChallenge>> {
  const { database, userId, factorId, purpose, limiter, rateLimitKey, ttlMs, now, } = options;
  const at = now();

  if (!limiter.peek(rateLimitKey, at,).allowed) {
    return fail("rate_limited", "MFA code already sent — try again shortly",);
  }

  limiter.record(rateLimitKey, at,);

  // The open challenge superseded below — re-activated if delivery fails, so
  // a failed resend never strands a user holding a delivered code.
  const prior = await database
    .selectFrom("auth_challenges",)
    .select("id",)
    .where("user_id", "=", userId,)
    .where("factor_id", "=", factorId,)
    .where("purpose", "=", purpose,)
    .where("consumed", "=", 0,)
    .orderBy("created_at", "desc",)
    .executeTakeFirst();

  const issued = await issueChallenge({
    database,
    userId,
    factorId,
    purpose,
    ...(ttlMs === undefined ? {} : { ttlMs, }),
    now,
  },);

  if (!issued.ok) {
    limiter.refund(rateLimitKey,);
    return issued;
  }

  const minutes = Math.round((issued.value.expiresAt - at) / 60_000,);
  const body = `Your verification code is: ${issued.value.code}\nIt expires in ${minutes} minute${
    minutes === 1 ? "" : "s"
  }. If you did not request this, ignore this message.`;

  const sent = await options.send({ issued: issued.value, body, at, },);

  if (!sent.ok) {
    limiter.refund(rateLimitKey,);
    // Delivery failed: the new code never arrived, so consume it and
    // re-activate the challenge it superseded — the user's delivered code
    // still verifies.
    await database.transaction().execute(async (trx,) => {
      await trx
        .updateTable("auth_challenges",)
        .set({ consumed: 1, },)
        .where("id", "=", issued.value.id,)
        .execute();

      if (prior) {
        await trx
          .updateTable("auth_challenges",)
          .set({ consumed: 0, },)
          .where("id", "=", prior.id,)
          .where("consumed", "=", 1,)
          .execute();
      }
    },);

    return fail("delivery_failed", options.deliveryFailedMessage(sent.message,),);
  }

  return issued;
}

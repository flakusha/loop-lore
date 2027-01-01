// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Single-use, expiring tokens for account email verification and password
 * reset. Only a SHA-256 digest is stored; the plaintext appears solely in the
 * delivered mail and in the request that consumes it.
 */
import type { Kysely, } from "kysely";
import { createHash, randomBytes, } from "node:crypto";
import type { DB, } from "../../db/schema";
import { uid, } from "../../utils";

export const AccountTokenPurpose = {
  VerifyEmail: "verify_email",
  ResetPassword: "reset_password",
  ChangeEmail: "change_email",
} as const;
export type AccountTokenPurpose = (typeof AccountTokenPurpose)[keyof typeof AccountTokenPurpose];

/** Delivery channel an account token travels over. Email is the default that preserves existing rows. */
export const AccountChannel = {
  Email: "email",
  Matrix: "matrix",
  Telegram: "telegram",
  Other: "other",
} as const;
export type AccountChannel = (typeof AccountChannel)[keyof typeof AccountChannel];

/**
 * @param value - raw channel from a request. @returns The channel, or null when unknown.
 */
export function normalizeAccountChannel(value: unknown,): AccountChannel | null {
  return typeof value === "string" && (Object.values(AccountChannel,) as string[]).includes(value,)
    ? value as AccountChannel
    : null;
}

/** Token lifetime — 30 minutes. */
export const ACCOUNT_TOKEN_TTL_MS = 30 * 60 * 1000;

/** Hex token shape emitted by {@link issueAccountToken}. */
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;

/** @param token - plaintext token. @returns Its stored digest. */
export function hashAccountToken(token: string,): string {
  return createHash("sha256",).update(token,).digest("hex",);
}

/** @param token - candidate plaintext token. @returns True for a well-formed token. */
export function isAccountToken(token: string,): boolean {
  return TOKEN_PATTERN.test(token,);
}

/** Options for {@link issueAccountToken}. */
export interface IssueAccountTokenOptions {
  database: Kysely<DB>;
  userId: string;
  purpose: AccountTokenPurpose;
  channel?: AccountChannel;
  /** Bound destination (e.g. pending address for change_email); null for verify/reset, whose target is the user row email. */
  target?: string | null;
  ttlMs?: number;
  now?: () => number;
}

/**
 * Supersede any open token for the same (user, purpose, channel) and issue a
 * new one. Channels are scoped independently so a code sent over one channel
 * never burns a still-valid code sent over another.
 * @throws {Error} When the token insert fails.
 * @param options Database, binding, channel, lifetime and clock.
 * @returns The plaintext token, shown once.
 */
export async function issueAccountToken(options: IssueAccountTokenOptions,): Promise<string> {
  const {
    database,
    userId,
    purpose,
    channel = AccountChannel.Email,
    target = null,
    ttlMs = ACCOUNT_TOKEN_TTL_MS,
    now = Date.now,
  } = options;

  const token = randomBytes(32,).toString("hex",);
  const at = now();

  await database.transaction().execute(async (trx,) => {
    await trx
      .updateTable("account_tokens",)
      .set({ consumed_at: at, },)
      .where("user_id", "=", userId,)
      .where("purpose", "=", purpose,)
      .where("channel", "=", channel,)
      .where("consumed_at", "is", null,)
      .execute();

    await trx
      .insertInto("account_tokens",)
      .values({
        id: uid(),
        user_id: userId,
        purpose,
        channel,
        token_hash: hashAccountToken(token,),
        expires_at: at + ttlMs,
        consumed_at: null,
        created_at: at,
        target,
      },)
      .execute();
  },);

  return token;
}

/** An unused, unexpired token row. */
export interface AccountTokenMatch {
  id: string;
  user_id: string;
  /** Bound destination for change_email tokens; null otherwise. */
  target: string | null;
}

/**
 * Look up a token without consuming it. Consumption is channel-agnostic on
 * purpose: a code verifies no matter which bound channel delivered it, so the
 * channel filter is opt-in (pass it only to pin a lookup to one channel).
 * @param options Database, token, purpose, optional channel and clock.
 * @returns The owning user and row id, or null when the token is unusable.
 */
export async function findAccountToken(options: {
  database: Kysely<DB>;
  token: string;
  purpose: AccountTokenPurpose;
  channel?: AccountChannel;
  now?: () => number;
},): Promise<AccountTokenMatch | null> {
  const { database, token, purpose, channel, now = Date.now, } = options;
  if (!isAccountToken(token,)) { return null; }

  let query = database
    .selectFrom("account_tokens",)
    .select(["id", "user_id", "target",],)
    .where("token_hash", "=", hashAccountToken(token,),)
    .where("purpose", "=", purpose,)
    .where("consumed_at", "is", null,)
    .where("expires_at", ">", now(),);

  if (channel !== undefined) {
    query = query.where("channel", "=", channel,);
  }

  return await query.executeTakeFirst() ?? null;
}

/**
 * Atomically flip a token to consumed. Callers run this inside the same
 * transaction as the user mutation so a failed mutation never burns a token.
 * @param options Database, token row id and clock.
 * @returns True when this caller won the single-use race.
 */
export async function consumeAccountToken(options: {
  database: Kysely<DB>;
  tokenId: string;
  now?: () => number;
},): Promise<boolean> {
  const { database, tokenId, now = Date.now, } = options;
  const result = await database
    .updateTable("account_tokens",)
    .set({ consumed_at: now(), },)
    .where("id", "=", tokenId,)
    .where("consumed_at", "is", null,)
    .executeTakeFirst();

  return Number(result.numUpdatedRows ?? 0,) === 1;
}

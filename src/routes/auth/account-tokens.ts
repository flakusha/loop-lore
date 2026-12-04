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
} as const;
export type AccountTokenPurpose = (typeof AccountTokenPurpose)[keyof typeof AccountTokenPurpose];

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
  ttlMs?: number;
  now?: () => number;
}

/**
 * Supersede any open token for the same (user, purpose) and issue a new one.
 * @throws {Error} When the token insert fails.
 * @param options Database, binding, lifetime and clock.
 * @returns The plaintext token, shown once.
 */
export async function issueAccountToken(options: IssueAccountTokenOptions,): Promise<string> {
  const { database, userId, purpose, ttlMs = ACCOUNT_TOKEN_TTL_MS, now = Date.now, } = options;
  const token = randomBytes(32,).toString("hex",);
  const at = now();

  await database.transaction().execute(async (trx,) => {
    await trx
      .updateTable("account_tokens",)
      .set({ consumed_at: at, },)
      .where("user_id", "=", userId,)
      .where("purpose", "=", purpose,)
      .where("consumed_at", "is", null,)
      .execute();

    await trx
      .insertInto("account_tokens",)
      .values({
        id: uid(),
        user_id: userId,
        purpose,
        token_hash: hashAccountToken(token,),
        expires_at: at + ttlMs,
        consumed_at: null,
        created_at: at,
      },)
      .execute();
  },);

  return token;
}

/** An unused, unexpired token row. */
export interface AccountTokenMatch {
  id: string;
  user_id: string;
}

/**
 * Look up a token without consuming it.
 * @param options Database, token, purpose and clock.
 * @returns The owning user and row id, or null when the token is unusable.
 */
export async function findAccountToken(options: {
  database: Kysely<DB>;
  token: string;
  purpose: AccountTokenPurpose;
  now?: () => number;
},): Promise<AccountTokenMatch | null> {
  const { database, token, purpose, now = Date.now, } = options;
  if (!isAccountToken(token,)) { return null; }

  return await database
    .selectFrom("account_tokens",)
    .select(["id", "user_id",],)
    .where("token_hash", "=", hashAccountToken(token,),)
    .where("purpose", "=", purpose,)
    .where("consumed_at", "is", null,)
    .where("expires_at", ">", now(),)
    .executeTakeFirst() ?? null;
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

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * One-time recovery codes for a TOTP factor.
 *
 * A recovery code stands in for an authenticator code when the device is
 * lost. Only the SHA-256 digest of a code is stored — the `account_tokens`
 * convention — and each code carries 80 random bits, so a leaked digest
 * cannot be guessed offline. A code is spent by a guarded update and never
 * works twice.
 */
import type { Kysely, } from "kysely";
import { createHash, randomBytes, } from "node:crypto";
import type { DB, } from "../../db/schema";
import { uid, } from "../../utils";
import { base32Encode, } from "./totp";

/** Codes minted per set. */
export const RECOVERY_CODE_COUNT = 10;

/** Random bytes per code — 80 bits. */
export const RECOVERY_CODE_BYTES = 10;

/** Characters per dash-separated group. */
const GROUP_LENGTH = 4;

/** Canonical shape: sixteen base32 characters in four groups. */
const CANONICAL_SHAPE = /^[A-Z2-7]{4}(?:-[A-Z2-7]{4}){3}$/;

/**
 * Fold what a user typed into the canonical `XXXX-XXXX-XXXX-XXXX` shape:
 * case, spaces and missing dashes are not part of the secret.
 * @param input - Typed code.
 * @returns The uppercase characters, grouped four per dash.
 */
export function normalizeRecoveryCode(input: string,): string {
  const compact = input.toUpperCase().replace(/[\s-]/g, "",);
  const groups: string[] = [];
  for (let at = 0; at < compact.length; at += GROUP_LENGTH) {
    groups.push(compact.slice(at, at + GROUP_LENGTH,),);
  }

  return groups.join("-",);
}

/**
 * Whether `input` is shaped like a recovery code. TOTP codes are six digits,
 * so the two kinds of code never collide.
 * @param input - Typed code.
 * @returns True when it normalizes to the canonical shape.
 */
export function isRecoveryCode(input: string,): boolean {
  return CANONICAL_SHAPE.test(normalizeRecoveryCode(input,),);
}

/**
 * The stored form of a canonical recovery code.
 * @param code - Canonical recovery code.
 * @returns Lowercase hex SHA-256 digest.
 */
export function hashRecoveryCode(code: string,): string {
  return createHash("sha256",).update(code, "utf8",).digest("hex",);
}

/**
 * Draw random bytes from the platform CSPRNG.
 * @param size - Number of bytes.
 * @returns The random bytes.
 */
function csprng(size: number,): Uint8Array {
  return new Uint8Array(randomBytes(size,),);
}

/**
 * Generate a fresh set of recovery codes.
 * @param random - Entropy source; defaults to the platform CSPRNG.
 * @returns Canonical codes — shown once, never stored as plaintext.
 */
export function generateRecoveryCodes(random: (size: number,) => Uint8Array = csprng,): string[] {
  return Array.from(
    { length: RECOVERY_CODE_COUNT, },
    () => normalizeRecoveryCode(base32Encode(random(RECOVERY_CODE_BYTES,),),),
  );
}

/** */
export interface RecoveryCodeStoreOptions {
  database: Kysely<DB>;
  userId: string;
  factorId: string;
  /** Clock in epoch ms; defaults to Date.now. */
  now?: () => number;
}

/**
 * Replace a factor's recovery codes with `codes`. The previous set stops
 * working, and only the digests of the new set are persisted.
 * @param options Database, owner, factor, the new codes, clock.
 */
export async function replaceRecoveryCodes(
  options: RecoveryCodeStoreOptions & { codes: string[] },
): Promise<void> {
  const { database, userId, factorId, now = Date.now, } = options;
  const createdAt = now();
  await database.transaction().execute(async (trx,) => {
    await trx.deleteFrom("auth_recovery_codes",).where("factor_id", "=", factorId,).execute();
    if (options.codes.length === 0) { return; }

    await trx
      .insertInto("auth_recovery_codes",)
      .values(options.codes.map((code,) => ({
        id: uid(),
        user_id: userId,
        factor_id: factorId,
        code_hash: hashRecoveryCode(code,),
        created_at: createdAt,
        used_at: null,
      })),)
      .execute();
  },);
}

/**
 * Spend one recovery code.
 * @param options Database, owner, factor, a canonical code, clock.
 * @returns True when this call spent the code; false when it is unknown or already used.
 */
export async function consumeRecoveryCode(
  options: RecoveryCodeStoreOptions & { code: string },
): Promise<boolean> {
  const { database, factorId, now = Date.now, } = options;
  const spent = await database
    .updateTable("auth_recovery_codes",)
    .set({ used_at: now(), },)
    .where("factor_id", "=", factorId,)
    .where("code_hash", "=", hashRecoveryCode(options.code,),)
    .where("used_at", "is", null,)
    .executeTakeFirst();

  return Number(spent.numUpdatedRows ?? 0,) === 1;
}

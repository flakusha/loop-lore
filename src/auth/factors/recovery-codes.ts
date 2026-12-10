// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * One-time recovery codes for a TOTP factor.
 *
 * A recovery code stands in for an authenticator code when the device is
 * lost. Only a salted argon2id hash of a code is stored, and each code carries
 * 80 random bits, so a leaked hash cannot be guessed offline. A code is spent
 * by a guarded update and never
 * works twice.
 */
import type { Insertable, Kysely, } from "kysely";
import { createHash, randomBytes, timingSafeEqual, } from "node:crypto";
import type { DB, } from "../../db/schema";
import { uid, } from "../../utils";
import { hashPassword, verifyPassword, } from "../password";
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

/** Shape of the pre-argon2id stored form: lowercase hex SHA-256. */
const LEGACY_DIGEST_SHAPE = /^[0-9a-f]{64}$/;

/**
 * The legacy stored form of a canonical recovery code: unsalted SHA-256.
 * Kept only so rows written before the argon2id switch still verify.
 * @param code - Canonical recovery code.
 * @returns Lowercase hex SHA-256 digest.
 */
export function legacyRecoveryCodeDigest(code: string,): string {
  return createHash("sha256",).update(code, "utf8",).digest("hex",);
}

/**
 * The stored form of a canonical recovery code: salted argon2id at the pinned
 * password cost, so the same code hashes differently every time.
 * @param code - Canonical recovery code.
 * @returns The argon2id hash.
 */
export async function hashRecoveryCode(code: string,): Promise<string> {
  return hashPassword(code,);
}

/**
 * Whether `code` matches `stored`, accepting both the argon2id form and the
 * legacy unsalted SHA-256 digest (compared in constant time).
 * @param code - Canonical recovery code.
 * @param stored - Stored hash.
 * @returns Whether the code matches.
 */
async function matchesStoredHash(code: string, stored: string,): Promise<boolean> {
  if (LEGACY_DIGEST_SHAPE.test(stored,)) {
    const digest = legacyRecoveryCodeDigest(code,);
    return timingSafeEqual(Buffer.from(digest, "hex",), Buffer.from(stored, "hex",),);
  }

  return verifyPassword(code, stored,);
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
  // argon2id allocates 64 MiB per hash at the pinned cost, so hash every code
  // before opening the write transaction and never hold the SQLite lock.
  const rows: Insertable<DB["auth_recovery_codes"]>[] = [];
  for (const code of options.codes) {
    rows.push({
      id: uid(),
      user_id: userId,
      factor_id: factorId,
      code_hash: await hashRecoveryCode(code,),
      created_at: createdAt,
      used_at: null,
    },);
  }

  await database.transaction().execute(async (trx,) => {
    await trx.deleteFrom("auth_recovery_codes",).where("factor_id", "=", factorId,).execute();
    if (rows.length === 0) { return; }

    await trx.insertInto("auth_recovery_codes",).values(rows,).execute();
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
  const { database, factorId, code, now = Date.now, } = options;
  const open = await database
    .selectFrom("auth_recovery_codes",)
    .select(["id", "code_hash",],)
    .where("factor_id", "=", factorId,)
    .where("used_at", "is", null,)
    .execute();

  // Salted hashes cannot be looked up by value: verify each open code in turn,
  // bounded by the size of the set, before touching the write path. Legacy rows
  // stay legacy until the next replaceRecoveryCodes, because re-hashing the rest
  // needs their plaintext, which is never held here.
  let matchedId: string | undefined;
  for (const row of open) {
    if (await matchesStoredHash(code, row.code_hash,)) {
      matchedId = row.id;
      break;
    }
  }

  if (matchedId === undefined) { return false; }

  const spent = await database
    .updateTable("auth_recovery_codes",)
    .set({ used_at: now(), },)
    .where("id", "=", matchedId,)
    .where("used_at", "is", null,)
    .executeTakeFirst();

  return Number(spent.numUpdatedRows ?? 0,) === 1;
}

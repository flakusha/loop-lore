// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TOTP authenticator factor lifecycle (Tier 1 item 1.8).
 *
 * Enrollment stores the shared secret sealed with the per-user KEK envelope
 * (`encryptVersioned` + `kekAad(userId, "totp")`, the same convention as the
 * BYOK store) beside `verified_at`. The plaintext secret is returned exactly
 * once, from {@link enrollTotpFactor}; no later call returns it. A factor is
 * honoured only after confirmation, and confirmation records the accepted
 * step in `totp_last_step` so the same code can never be replayed — the
 * store refuses any step `<= totp_last_step` on every later verification.
 */
import type { Kysely, } from "kysely";
import { decryptValue, deriveUserKek, encryptVersioned, kekAad, } from "../../crypto/byok";
import { FactorKind, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { uid, } from "../../utils";
import { fail, } from "./challenge";
import {
  consumeRecoveryCode,
  generateRecoveryCodes,
  isRecoveryCode,
  normalizeRecoveryCode,
  replaceRecoveryCodes,
} from "./recovery-codes";
import {
  base32Decode,
  buildOtpauthUri,
  generateTotpSecret,
  isTotpCode,
  matchTotp,
} from "./totp";
import type { ChallengeResult, } from "./types";

/** Issuer shown in authenticator entries when the caller does not pick one. */
export const TOTP_ISSUER = "Loop Lore";

/** AAD discriminator binding a sealed TOTP secret to its owner + purpose. */
const TOTP_AAD_PROVIDER = "totp";

/** */
export interface EnrollTotpOptions {
  database: Kysely<DB>;
  userId: string;
  /** `config.byoKey.encryptionKey` — master secret the per-user KEK derives from. */
  encryptionKey: string;
  /** Account label in the otpauth URI; defaults to the user id. */
  account?: string;
  /** Issuer in the otpauth URI; defaults to {@link TOTP_ISSUER}. */
  issuer?: string;
  /** Clock in epoch ms; defaults to Date.now. */
  now?: () => number;
}

/** Enrollment result — `secret`/`otpauthUri` are shown once and never again. */
export interface EnrolledTotp {
  factorId: string;
  secret: string;
  otpauthUri: string;
}

/** */
export interface TotpFactorOptions {
  database: Kysely<DB>;
  userId: string;
  factorId: string;
  /** `config.byoKey.encryptionKey` — master secret the per-user KEK derives from. */
  encryptionKey: string;
  /** Clock in epoch ms; defaults to Date.now. */
  now?: () => number;
}

/** How a verified code was spent. */
export type TotpVerifyVia = "totp" | "recovery";

/** */
export interface ListedFactor {
  factorId: string;
  kind: string;
  target: string | null;
  verifiedAt: number | null;
  createdAt: number;
}

/**
 * Seal a base32 TOTP secret for one user.
 * @param encryptionKey Master secret.
 * @param userId Owner of the factor.
 * @param secretBase32 Plaintext base32 secret (returned to the caller once).
 * @returns The versioned AES-GCM envelope.
 * @throws {Error} When `encryptionKey` is empty — enrollment fails closed.
 */
async function sealSecret(encryptionKey: string, userId: string, secretBase32: string,): Promise<string> {
  if (!encryptionKey) { throw new Error("TOTP secret encryption key is not configured",); }
  const kek = await deriveUserKek(encryptionKey, userId,);
  return encryptVersioned(secretBase32, kek, kekAad(userId, TOTP_AAD_PROVIDER,),);
}

/**
 * Unseal a factor stored TOTP secret.
 * @param encryptionKey Master secret.
 * @param userId Owner of the factor.
 * @param sealed Stored envelope.
 * @returns The plaintext base32 secret.
 * @throws {Error} When the envelope does not decrypt for this owner.
 */
async function unsealSecret(encryptionKey: string, userId: string, sealed: string,): Promise<string> {
  const kek = await deriveUserKek(encryptionKey, userId,);
  return decryptValue(sealed, kek, kekAad(userId, TOTP_AAD_PROVIDER,),);
}

/**
 * Enroll an unconfirmed TOTP factor and return its secret + otpauth URI once.
 * The factor carries no auth power until {@link confirmTotpFactor} succeeds.
 * @param options Database, owner, encryption key, labels, clock.
 * @returns The new factor id, the one-time secret and the QR URI.
 * @throws {Error} When `encryptionKey` is empty.
 */
export async function enrollTotpFactor(options: EnrollTotpOptions,): Promise<EnrolledTotp> {
  const { database, userId, encryptionKey, now = Date.now, } = options;
  const issuer = options.issuer ?? TOTP_ISSUER;
  const account = options.account ?? userId;
  const secret = generateTotpSecret();
  const sealed = await sealSecret(encryptionKey, userId, secret,);
  const factorId = uid();

  await database.insertInto("auth_factors",).values({
    id: factorId,
    user_id: userId,
    kind: FactorKind.Totp,
    target: null,
    totp_secret_encrypted: sealed,
    totp_last_step: null,
    created_at: now(),
    verified_at: null,
  },).execute();

  return { factorId, secret, otpauthUri: buildOtpauthUri({ account, issuer, secret, },), };
}

/** The factor row fields the verify/confirm paths need. */
interface TotpFactorRow {
  kind: string;
  verified_at: number | null;
  totp_secret_encrypted: string | null;
  totp_last_step: number | null;
}

/**
 * Load a TOTP factor owned by `userId`.
 * @param database Database.
 * @param userId Owner.
 * @param factorId Factor.
 * @returns The row, or undefined when unknown, foreign or not TOTP.
 */
async function loadTotpFactor(
  database: Kysely<DB>,
  userId: string,
  factorId: string,
): Promise<TotpFactorRow | undefined> {
  const row = await database
    .selectFrom("auth_factors",)
    .select(["kind", "verified_at", "totp_secret_encrypted", "totp_last_step",],)
    .where("id", "=", factorId,)
    .where("user_id", "=", userId,)
    .executeTakeFirst();

  if (row === undefined || row.kind !== FactorKind.Totp || row.totp_secret_encrypted === null) {
    return undefined;
  }

  return row;
}

/**
 * Confirm enrollment with a valid code: activates the factor, records the
 * accepted step and mints the one-time recovery-code set (returned once).
 * @param options Database, owner, factor, code, encryption key, clock.
 * @returns The recovery codes, or a typed failure (wrong/replayed code).
 * @throws {Error} When the stored secret cannot be decrypted.
 */
export async function confirmTotpFactor(
  options: TotpFactorOptions & { code: string },
): Promise<ChallengeResult<{ recoveryCodes: string[] }>> {
  const { database, userId, factorId, code, encryptionKey, now = Date.now, } = options;
  const row = await loadTotpFactor(database, userId, factorId,);
  if (row === undefined) { return fail("not_found", "No such factor for this user",); }
  if (row.verified_at !== null) { return fail("consumed", "Factor already confirmed",); }

  const secret = await unsealSecret(encryptionKey, userId, row.totp_secret_encrypted!,);
  const step = matchTotp(base32Decode(secret,), code, now(),);
  if (step === null || (row.totp_last_step !== null && step <= row.totp_last_step)) {
    return fail("invalid_code", "Invalid code",);
  }

  const activated = await database
    .updateTable("auth_factors",)
    .set({ verified_at: now(), totp_last_step: step, },)
    .where("id", "=", factorId,)
    .where("user_id", "=", userId,)
    .where("verified_at", "is", null,)
    .executeTakeFirst();

  if (Number(activated.numUpdatedRows ?? 0,) !== 1) {
    return fail("consumed", "Factor already confirmed",);
  }

  const recoveryCodes = generateRecoveryCodes();
  await replaceRecoveryCodes({ database, userId, factorId, codes: recoveryCodes, now, },);

  return { ok: true, value: { recoveryCodes, }, };
}

/**
 * Verify a TOTP code (or a one-time recovery code) against a confirmed
 * factor. A TOTP stepcode is spent by advancing `totp_last_step`; the same
 * or an older step is refused forever, for every purpose.
 * @param options Database, owner, factor, code, encryption key, clock.
 * @returns How the code verified, or a typed failure.
 * @throws {Error} When the stored secret cannot be decrypted.
 */
export async function verifyTotpFactor(
  options: TotpFactorOptions & { code: string },
): Promise<ChallengeResult<{ via: TotpVerifyVia }>> {
  const { database, userId, factorId, code, encryptionKey, now = Date.now, } = options;
  const row = await loadTotpFactor(database, userId, factorId,);
  // Unconfirmed factors have zero auth power and read as not found.
  if (row === undefined || row.verified_at === null) {
    return fail("not_found", "No such factor for this user",);
  }

  if (isRecoveryCode(code,)) {
    const spent = await consumeRecoveryCode({
      database,
      userId,
      factorId,
      code: normalizeRecoveryCode(code,),
      now,
    },);

    return spent
      ? { ok: true, value: { via: "recovery", }, }
      : fail("invalid_code", "Invalid code",);
  }

  if (!isTotpCode(code,)) { return fail("invalid_code", "Invalid code",); }

  const secret = await unsealSecret(encryptionKey, userId, row.totp_secret_encrypted!,);
  const step = matchTotp(base32Decode(secret,), code, now(),);
  if (step === null || (row.totp_last_step !== null && step <= row.totp_last_step)) {
    return fail("invalid_code", "Invalid code",);
  }

  // Spend the step with a compare-and-swap on the previously read value, so
  // concurrent submissions of the same code can only win once.
  const spend = database
    .updateTable("auth_factors",)
    .set({ totp_last_step: step, },)
    .where("id", "=", factorId,)
    .where("user_id", "=", userId,);

  const guarded = row.totp_last_step === null
    ? spend.where("totp_last_step", "is", null,)
    : spend.where("totp_last_step", "=", row.totp_last_step,);

  const spent = await guarded.executeTakeFirst();

  if (Number(spent.numUpdatedRows ?? 0,) !== 1) {
    return fail("invalid_code", "Invalid code",);
  }

  return { ok: true, value: { via: "totp", }, };
}

/**
 * Disable a TOTP factor. Requires a currently valid code (TOTP or recovery):
 * verification runs first, so a wrong code leaves the factor untouched.
 * @param options Database, owner, factor, code, encryption key, clock.
 * @returns Ok once the factor row (and its recovery codes, by cascade) is gone.
 * @throws {Error} When the stored secret cannot be decrypted.
 */
export async function disableTotpFactor(
  options: TotpFactorOptions & { code: string },
): Promise<ChallengeResult<{ disabled: true }>> {
  const verified = await verifyTotpFactor(options,);
  if (!verified.ok) { return verified; }

  await options.database
    .deleteFrom("auth_factors",)
    .where("id", "=", options.factorId,)
    .where("user_id", "=", options.userId,)
    .where("kind", "=", FactorKind.Totp,)
    .execute();

  return { ok: true, value: { disabled: true, }, };
}

/**
 * List the factors of one user for enumeration surfaces. Carries kind and
 * verification state only — never secret material.
 * @param options Database and owner.
 * @returns The factors of the user, oldest first.
 */
export async function listAuthFactors(options: {
  database: Kysely<DB>;
  userId: string;
},): Promise<ListedFactor[]> {
  const rows = await options.database
    .selectFrom("auth_factors",)
    .select(["id", "kind", "target", "verified_at", "created_at",],)
    .where("user_id", "=", options.userId,)
    .orderBy("created_at", "asc",)
    .execute();

  return rows.map((row,) => ({
    factorId: row.id,
    kind: row.kind,
    target: row.target,
    verifiedAt: row.verified_at,
    createdAt: row.created_at,
  }));
}

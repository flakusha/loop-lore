// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TOTP factor lifecycle tests: enroll -> confirm -> verify (login/stepup
 * code path), replay refusal, unconfirmed-factor refusal, recovery codes
 * and code-gated disable. Deterministic via an injected clock.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { FactorKind, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { isRecoveryCode, } from "./recovery-codes";
import { base32Decode, totp, } from "./totp";
import {
  confirmTotpFactor,
  disableTotpFactor,
  enrollTotpFactor,
  listAuthFactors,
  TOTP_ISSUER,
  verifyTotpFactor,
} from "./totp-enrollment";

/** Fixed epoch-ms start of the injected clock. */
const T0 = 1_700_000_000_000;

/** Master secret the per-user KEKs derive from in these tests. */
const ENCRYPTION_KEY = "test-totp-master-secret-0123456789";

let fixture: TestDb | undefined;
let db: Kysely<DB>;
let clock: number;

/** The injected clock every service call runs on. */
const now = (): number => clock;

/** The authenticator code for `secret` at `atMs` (defaults to the clock). */
function codeFor(secret: string, atMs: number = clock,): string {
  return totp(base32Decode(secret,), atMs,);
}

beforeEach(async () => {
  fixture = await createTestDb();
  db = fixture.db;
  clock = T0;
},);

afterEach(async () => {
  if (fixture) {
    await destroyTestDb(fixture,);
    fixture = undefined;
  }
},);

/** Seed one user. */
async function seedUser(): Promise<string> {
  return insertUsers(db, "totp-user", "TOTP User",);
}

/** Enroll a factor for `userId` and return the one-time enrollment material. */
async function enroll(userId: string,) {
  return enrollTotpFactor({ database: db, userId, encryptionKey: ENCRYPTION_KEY, account: "totp-user", now, },);
}

describe("enrollTotpFactor", () => {
  test("stores a sealed secret on an unconfirmed totp factor and returns the secret once", async () => {
    const userId = await seedUser();
    const enrolled = await enroll(userId,);

    expect(enrolled.secret,).toMatch(/^[A-Z2-7]+$/,);
    expect(enrolled.otpauthUri,).toContain(`secret=${enrolled.secret}`,);

    const row = await db
      .selectFrom("auth_factors",)
      .selectAll()
      .where("id", "=", enrolled.factorId,)
      .executeTakeFirst();

    expect(row?.kind,).toBe(FactorKind.Totp,);
    expect(row?.verified_at,).toBeNull();
    expect(row?.target,).toBeNull();
    expect(row?.totp_secret_encrypted,).not.toBeNull();
    expect(row?.totp_secret_encrypted,).not.toContain(enrolled.secret,);
    expect(row?.totp_last_step,).toBeNull();
  });

  test("fails closed without an encryption key", async () => {
    const userId = await seedUser();
    await expect(enrollTotpFactor({
      database: db,
      userId,
      encryptionKey: "",
      now,
    },),).rejects.toThrow("not configured",);

    expect(await db.selectFrom("auth_factors",).selectAll().execute(),).toHaveLength(0,);
  });
});

describe("enrollTotpFactor default issuer", () => {
  test("uses TOTP_ISSUER and the user id as account when labels are omitted", async () => {
    const userId = await seedUser();
    const enrolled = await enrollTotpFactor({ database: db, userId, encryptionKey: ENCRYPTION_KEY, now, },);
    const query = new URLSearchParams(enrolled.otpauthUri.split("?",)[1],);
    expect(query.get("issuer",),).toBe(TOTP_ISSUER,);
    expect(enrolled.otpauthUri.startsWith(`otpauth://totp/${encodeURIComponent(TOTP_ISSUER,)}:${userId}?`,),).toBe(
      true,
    );
  });
});

describe("confirmTotpFactor + verifyTotpFactor", () => {
  test("happy path: confirm activates, next-step code verifies, replay is refused", async () => {
    const userId = await seedUser();
    const enrolled = await enroll(userId,);

    const confirmed = await confirmTotpFactor({
      database: db,
      userId,
      factorId: enrolled.factorId,
      code: codeFor(enrolled.secret,),
      encryptionKey: ENCRYPTION_KEY,
      now,
    },);

    expect(confirmed.ok,).toBe(true,);
    if (!confirmed.ok) { throw new Error("confirm failed",); }
    expect(confirmed.value.recoveryCodes,).toHaveLength(10,);
    for (const code of confirmed.value.recoveryCodes) { expect(isRecoveryCode(code,),).toBe(true,); }
    // The confirmation result never carries the shared secret.
    expect(JSON.stringify(confirmed.value,),).not.toContain(enrolled.secret,);

    clock += 30_000;
    const nextCode = codeFor(enrolled.secret,);
    const verified = await verifyTotpFactor({
      database: db,
      userId,
      factorId: enrolled.factorId,
      code: nextCode,
      encryptionKey: ENCRYPTION_KEY,
      now,
    },);

    expect(verified.ok,).toBe(true,);
    if (!verified.ok) { throw new Error("verify failed",); }
    expect(verified.value.via,).toBe("totp",);

    const replay = await verifyTotpFactor({
      database: db,
      userId,
      factorId: enrolled.factorId,
      code: nextCode,
      encryptionKey: ENCRYPTION_KEY,
      now,
    },);

    expect(replay.ok,).toBe(false,);
    if (replay.ok) { throw new Error("replay unexpectedly verified",); }
    expect(replay.error.code,).toBe("invalid_code",);
  });

  test("wrong codes are rejected at confirm and at verify", async () => {
    const userId = await seedUser();
    const enrolled = await enroll(userId,);
    const wrong = codeFor(enrolled.secret, clock + 300_000,);

    const confirmed = await confirmTotpFactor({
      database: db,
      userId,
      factorId: enrolled.factorId,
      code: wrong,
      encryptionKey: ENCRYPTION_KEY,
      now,
    },);

    expect(confirmed.ok,).toBe(false,);
    const row = await db.selectFrom("auth_factors",).select("verified_at",).where("id", "=", enrolled.factorId,)
      .executeTakeFirst();

    expect(row?.verified_at,).toBeNull();

    // Confirm properly, then the far-future wrong code still fails verify.
    const ok = await confirmTotpFactor({
      database: db,
      userId,
      factorId: enrolled.factorId,
      code: codeFor(enrolled.secret,),
      encryptionKey: ENCRYPTION_KEY,
      now,
    },);

    expect(ok.ok,).toBe(true,);
    const verified = await verifyTotpFactor({
      database: db,
      userId,
      factorId: enrolled.factorId,
      code: wrong,
      encryptionKey: ENCRYPTION_KEY,
      now,
    },);

    expect(verified.ok,).toBe(false,);
  });

  test("unconfirmed factors are not honoured at login", async () => {
    const userId = await seedUser();
    const enrolled = await enroll(userId,);

    const verified = await verifyTotpFactor({
      database: db,
      userId,
      factorId: enrolled.factorId,
      code: codeFor(enrolled.secret,),
      encryptionKey: ENCRYPTION_KEY,
      now,
    },);

    expect(verified.ok,).toBe(false,);
    if (verified.ok) { throw new Error("unconfirmed factor verified",); }
    expect(verified.error.code,).toBe("not_found",);
  });

  test("a code from the previous step still confirms (drift window)", async () => {
    const userId = await seedUser();
    const enrolled = await enroll(userId,);
    const confirmed = await confirmTotpFactor({
      database: db,
      userId,
      factorId: enrolled.factorId,
      code: codeFor(enrolled.secret, T0 - 30_000,),
      encryptionKey: ENCRYPTION_KEY,
      now,
    },);

    expect(confirmed.ok,).toBe(true,);
  });

  test("foreign factors read as not found", async () => {
    const userId = await seedUser();
    const otherId = await insertUsers(db, "totp-other", "Other",);
    const enrolled = await enroll(userId,);
    const verified = await verifyTotpFactor({
      database: db,
      userId: otherId,
      factorId: enrolled.factorId,
      code: codeFor(enrolled.secret,),
      encryptionKey: ENCRYPTION_KEY,
      now,
    },);

    expect(verified.ok,).toBe(false,);
    if (verified.ok) { throw new Error("foreign factor verified",); }
    expect(verified.error.code,).toBe("not_found",);
  });
});

describe("recovery codes", () => {
  test("a recovery code verifies once and is then spent", async () => {
    const userId = await seedUser();
    const enrolled = await enroll(userId,);
    const confirmed = await confirmTotpFactor({
      database: db,
      userId,
      factorId: enrolled.factorId,
      code: codeFor(enrolled.secret,),
      encryptionKey: ENCRYPTION_KEY,
      now,
    },);

    if (!confirmed.ok) { throw new Error("confirm failed",); }
    const [recovery,] = confirmed.value.recoveryCodes as [string,];

    const first = await verifyTotpFactor({
      database: db,
      userId,
      factorId: enrolled.factorId,
      code: recovery,
      encryptionKey: ENCRYPTION_KEY,
      now,
    },);

    expect(first.ok,).toBe(true,);
    if (!first.ok) { throw new Error("recovery verify failed",); }
    expect(first.value.via,).toBe("recovery",);

    const second = await verifyTotpFactor({
      database: db,
      userId,
      factorId: enrolled.factorId,
      code: recovery,
      encryptionKey: ENCRYPTION_KEY,
      now,
    },);

    expect(second.ok,).toBe(false,);
  });
});

describe("disableTotpFactor", () => {
  test("requires a valid code; a valid code deletes the factor", async () => {
    const userId = await seedUser();
    const enrolled = await enroll(userId,);
    const confirmed = await confirmTotpFactor({
      database: db,
      userId,
      factorId: enrolled.factorId,
      code: codeFor(enrolled.secret,),
      encryptionKey: ENCRYPTION_KEY,
      now,
    },);

    if (!confirmed.ok) { throw new Error("confirm failed",); }

    const refused = await disableTotpFactor({
      database: db,
      userId,
      factorId: enrolled.factorId,
      code: codeFor(enrolled.secret, T0 + 300_000,),
      encryptionKey: ENCRYPTION_KEY,
      now,
    },);

    expect(refused.ok,).toBe(false,);
    expect(await db.selectFrom("auth_factors",).selectAll().execute(),).toHaveLength(1,);

    clock += 30_000;
    const disabled = await disableTotpFactor({
      database: db,
      userId,
      factorId: enrolled.factorId,
      code: codeFor(enrolled.secret,),
      encryptionKey: ENCRYPTION_KEY,
      now,
    },);

    expect(disabled.ok,).toBe(true,);
    expect(await db.selectFrom("auth_factors",).selectAll().execute(),).toHaveLength(0,);
    expect(await db.selectFrom("auth_recovery_codes",).selectAll().execute(),).toHaveLength(0,);
  });
});

describe("listAuthFactors", () => {
  test("enumerates kind + verification state without secret material", async () => {
    const userId = await seedUser();
    const enrolled = await enroll(userId,);
    const listed = await listAuthFactors({ database: db, userId, },);
    expect(listed,).toHaveLength(1,);
    expect(listed[0]?.kind,).toBe(FactorKind.Totp,);
    expect(listed[0]?.verifiedAt,).toBeNull();
    expect(JSON.stringify(listed,),).not.toContain(enrolled.secret,);
  });
});

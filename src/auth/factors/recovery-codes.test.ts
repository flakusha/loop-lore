// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { FactorKind, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertAuthFactors, insertUsers, } from "../../test-utils/insert-helpers";
import { verifyPassword, } from "../password";
import {
  consumeRecoveryCode,
  generateRecoveryCodes,
  hashRecoveryCode,
  isRecoveryCode,
  legacyRecoveryCodeDigest,
  normalizeRecoveryCode,
  RECOVERY_CODE_BYTES,
  RECOVERY_CODE_COUNT,
  replaceRecoveryCodes,
} from "./recovery-codes";
let fixture: TestDb | undefined;
let db: Kysely<DB>;
const T0 = 1_700_000_000_000;
const now = (): number => T0;
beforeEach(async () => {
  fixture = await createTestDb();
  db = fixture.db;
},);

afterEach(async () => {
  if (fixture) {
    await destroyTestDb(fixture,);
    fixture = undefined;
  }
},);

async function seedFactor(): Promise<{ userId: string; factorId: string }> {
  const userId = await insertUsers(db, "recovery-user", "Recovery User",);
  const factorId = await insertAuthFactors(db, userId, FactorKind.Totp, T0, { verified_at: T0, },);
  return { userId, factorId, };
}

describe("normalizeRecoveryCode / isRecoveryCode", () => {
  test("folds case, spaces and missing dashes into the canonical shape", () => {
    expect(normalizeRecoveryCode("abcd efgh-2345 6723",),).toBe("ABCD-EFGH-2345-6723",);
    expect(normalizeRecoveryCode("ABCDEFGH23456723",),).toBe("ABCD-EFGH-2345-6723",);
    expect(isRecoveryCode("abcd efgh23456723",),).toBe(true,);
  });

  test("non-recovery shapes are not recovery codes", () => {
    expect(isRecoveryCode("123456",),).toBe(false,);
    expect(isRecoveryCode("ABCD-EFGH",),).toBe(false,);
    expect(isRecoveryCode("",),).toBe(false,);
  });
});

describe("hashRecoveryCode", () => {
  test("is a salted argon2id hash, never the plaintext or a fixed digest", async () => {
    const code = "ABCD-EFGH-2345-6723";
    const hash = await hashRecoveryCode(code,);
    expect(hash,).toStartWith("$argon2id$",);
    expect(hash,).not.toContain(code,);
    expect(await verifyPassword(code, hash,),).toBe(true,);
    expect(await verifyPassword("ABCD-EFGH-2345-6722", hash,),).toBe(false,);
    expect(await hashRecoveryCode(code,),).not.toBe(hash,);
  });
});

describe("generateRecoveryCodes", () => {
  test("mints RECOVERY_CODE_COUNT canonical codes, drawing RECOVERY_CODE_BYTES each", () => {
    const sizes: number[] = [];
    let draw = 0;
    const codes = generateRecoveryCodes((size,) => {
      sizes.push(size,);
      draw += 1;
      return new Uint8Array(size,).fill(draw,);
    },);

    expect(codes,).toHaveLength(RECOVERY_CODE_COUNT,);
    expect(sizes,).toEqual(Array.from({ length: RECOVERY_CODE_COUNT, }, () => RECOVERY_CODE_BYTES,),);
    for (const code of codes) { expect(isRecoveryCode(code,),).toBe(true,); }
    expect(new Set(codes,).size,).toBe(RECOVERY_CODE_COUNT,);
  });

  test("default CSPRNG codes are canonical and unique", () => {
    const codes = generateRecoveryCodes();
    expect(codes,).toHaveLength(RECOVERY_CODE_COUNT,);
    for (const code of codes) {
      expect(normalizeRecoveryCode(code,),).toBe(code,);
      expect(/^[A-Z2-7]{4}(?:-[A-Z2-7]{4}){3}$/.test(code,),).toBe(true,);
    }

    expect(new Set(codes,).size,).toBe(RECOVERY_CODE_COUNT,);
  });
});

describe("replaceRecoveryCodes + consumeRecoveryCode", () => {
  test("stores only digests; a code spends exactly once; unknown codes refuse", async () => {
    const { userId, factorId, } = await seedFactor();
    const codes = generateRecoveryCodes();
    await replaceRecoveryCodes({ database: db, userId, factorId, codes, now, },);
    const rows = await db.selectFrom("auth_recovery_codes",).selectAll().where("factor_id", "=", factorId,).execute();
    expect(rows,).toHaveLength(RECOVERY_CODE_COUNT,);
    for (const row of rows) {
      expect(row.user_id,).toBe(userId,);
      expect(row.used_at,).toBeNull();
      expect(row.created_at,).toBe(T0,);
      expect(codes,).not.toContain(row.code_hash,);
      expect(row.code_hash,).toStartWith("$argon2id$",);
    }

    const [first,] = codes as [string,];
    expect(await consumeRecoveryCode({ database: db, userId, factorId, code: first, now, },),).toBe(true,);
    const spent = await db.selectFrom("auth_recovery_codes",).select("used_at",).where(
      "used_at",
      "=",
      T0,
    ).execute();

    expect(spent,).toHaveLength(1,);
    expect(await consumeRecoveryCode({ database: db, userId, factorId, code: first, now, },),).toBe(false,);
    expect(await consumeRecoveryCode({ database: db, userId, factorId, code: "ZZZZ-ZZZZ-ZZZZ-ZZZZ", now, },),).toBe(
      false,
    );

    const otherFactorId = await insertAuthFactors(db, userId, FactorKind.Totp, T0, { verified_at: T0, },);
    expect(
      await consumeRecoveryCode({ database: db, userId, factorId: otherFactorId, code: codes[1] as string, now, },),
    ).toBe(false,);
  });

  test("replacing the set burns the previous codes", async () => {
    const { userId, factorId, } = await seedFactor();
    const oldCodes = generateRecoveryCodes();
    await replaceRecoveryCodes({ database: db, userId, factorId, codes: oldCodes, now, },);
    const newCodes = generateRecoveryCodes();
    await replaceRecoveryCodes({ database: db, userId, factorId, codes: newCodes, now, },);
    expect(await db.selectFrom("auth_recovery_codes",).selectAll().execute(),).toHaveLength(RECOVERY_CODE_COUNT,);
    expect(await consumeRecoveryCode({ database: db, userId, factorId, code: oldCodes[0] as string, now, },),).toBe(
      false,
    );

    expect(await consumeRecoveryCode({ database: db, userId, factorId, code: newCodes[0] as string, now, },),).toBe(
      true,
    );
  });

  test("replacing with an empty set clears all codes", async () => {
    const { userId, factorId, } = await seedFactor();
    const codes = generateRecoveryCodes();
    await replaceRecoveryCodes({ database: db, userId, factorId, codes, now, },);
    await replaceRecoveryCodes({ database: db, userId, factorId, codes: [], now, },);
    expect(await db.selectFrom("auth_recovery_codes",).selectAll().execute(),).toHaveLength(0,);
    expect(await consumeRecoveryCode({ database: db, userId, factorId, code: codes[0] as string, now, },),).toBe(
      false,
    );
  });

  test("legacy SHA-256 rows still verify while new rows use argon2id", async () => {
    const { userId, factorId, } = await seedFactor();
    const legacy = "ABCD-EFGH-2345-6723";
    const modern = "WXYZ-2345-6723-ABCD";
    await db.insertInto("auth_recovery_codes",).values([
      {
        id: "legacy-1",
        user_id: userId,
        factor_id: factorId,
        code_hash: legacyRecoveryCodeDigest(legacy,),
        created_at: T0,
        used_at: null,
      },
      {
        id: "modern-1",
        user_id: userId,
        factor_id: factorId,
        code_hash: await hashRecoveryCode(modern,),
        created_at: T0,
        used_at: null,
      },
    ],).execute();

    expect(await consumeRecoveryCode({ database: db, userId, factorId, code: legacy, now, },),).toBe(true,);
    expect(await consumeRecoveryCode({ database: db, userId, factorId, code: legacy, now, },),).toBe(false,);
    expect(await consumeRecoveryCode({ database: db, userId, factorId, code: modern, now, },),).toBe(true,);
  });
});

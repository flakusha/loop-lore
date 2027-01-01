// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct unit tests for the single-use account token store: hashing, shape
 * checks, issue/find/consume, expiry and purpose isolation. Hermetic SQLite,
 * no network, no shared limiter state.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  AccountTokenPurpose,
  consumeAccountToken,
  findAccountToken,
  hashAccountToken,
  isAccountToken,
  issueAccountToken,
} from "./account-tokens";

const USER_ID = "token-user-1";
const CLOCK = 1_800_000_000_000;

async function seedUser(fixture: TestDb,): Promise<void> {
  await fixture.db.insertInto("users",).values({
    id: USER_ID,
    username: "token-user",
    display_name: "Token User",
    secret_hash: "test-hash",
    email: "token@example.com",
    role: "user",
    status: "active",
    settings: "{}",
  },).execute();
}

describe("account tokens", () => {
  let fixture: TestDb;

  beforeEach(async () => {
    fixture = await createTestDb();
    await seedUser(fixture,);
  },);

  afterEach(() => {
    fixture.sqlite.close();
  },);

  test("hashAccountToken digests and isAccountToken validates shape", () => {
    const digest = hashAccountToken("a".repeat(64,),);
    expect(digest,).toMatch(/^[a-f0-9]{64}$/,);
    expect(hashAccountToken("a".repeat(64,),),).toBe(digest,);
    expect(hashAccountToken("b".repeat(64,),),).not.toBe(digest,);
    expect(isAccountToken("a".repeat(64,),),).toBe(true,);
    expect(isAccountToken("short",),).toBe(false,);
    expect(isAccountToken("g".repeat(64,),),).toBe(false,);
  });

  test("issueAccountToken supersedes, findAccountToken isolates purpose, consumeAccountToken is single use", async () => {
    const first = await issueAccountToken({
      database: fixture.db,
      userId: USER_ID,
      purpose: AccountTokenPurpose.VerifyEmail,
      now: () => CLOCK,
    },);

    expect(isAccountToken(first,),).toBe(true,);

    const second = await issueAccountToken({
      database: fixture.db,
      userId: USER_ID,
      purpose: AccountTokenPurpose.VerifyEmail,
      now: () => CLOCK,
    },);

    expect(second,).not.toBe(first,);

    expect(
      await findAccountToken({
        database: fixture.db,
        token: first,
        purpose: AccountTokenPurpose.VerifyEmail,
        now: () => CLOCK,
      },),
    ).toBeNull();

    expect(
      await findAccountToken({
        database: fixture.db,
        token: "z".repeat(64,),
        purpose: AccountTokenPurpose.VerifyEmail,
        now: () => CLOCK,
      },),
    ).toBeNull();

    expect(
      await findAccountToken({
        database: fixture.db,
        token: second,
        purpose: AccountTokenPurpose.ResetPassword,
        now: () => CLOCK,
      },),
    ).toBeNull();

    const match = await findAccountToken({
      database: fixture.db,
      token: second,
      purpose: AccountTokenPurpose.VerifyEmail,
      now: () => CLOCK,
    },);

    expect(match?.user_id,).toBe(USER_ID,);

    expect(await consumeAccountToken({ database: fixture.db, tokenId: match?.id ?? "", now: () => CLOCK, },),).toBe(
      true,
    );

    expect(await consumeAccountToken({ database: fixture.db, tokenId: match?.id ?? "", now: () => CLOCK, },),).toBe(
      false,
    );

    expect(
      await findAccountToken({
        database: fixture.db,
        token: second,
        purpose: AccountTokenPurpose.VerifyEmail,
        now: () => CLOCK,
      },),
    ).toBeNull();
  });

  test("expired tokens are unusable", async () => {
    const token = await issueAccountToken({
      database: fixture.db,
      userId: USER_ID,
      purpose: AccountTokenPurpose.ResetPassword,
      ttlMs: 1_000,
      now: () => CLOCK,
    },);

    expect(
      await findAccountToken({
        database: fixture.db,
        token,
        purpose: AccountTokenPurpose.ResetPassword,
        now: () => CLOCK + 1_001,
      },),
    ).toBeNull();
  });
});

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { mkdirSync, mkdtempSync, rmSync, } from "node:fs";
import { join, } from "node:path";
import { ActorType, UserRole, UserStatus, } from "../db/enums";
import { setTestDatabase, } from "../db/index";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { claimSoloUser, runClaimSoloCli, validateClaimPassword, validateClaimUsername, } from "./claim-solo";

describe("claim-solo validation", () => {
  test("accepts a normal handle", () => {
    expect(validateClaimUsername("alice_1",),).toBe("alice_1",);
    expect(validateClaimUsername("  bob  ",),).toBe("bob",);
  });

  test("rejects bad usernames", () => {
    expect(() => validateClaimUsername("",)).toThrow(/Invalid --username/,);
    expect(() => validateClaimUsername("ab",)).toThrow(/Invalid --username/,);
    expect(() => validateClaimUsername("has space",)).toThrow(/Invalid --username/,);
    expect(() => validateClaimUsername("a".repeat(33,),)).toThrow(/Invalid --username/,);
  });

  test("rejects short password", () => {
    expect(() => validateClaimPassword("short",)).toThrow(/at least 8/,);
    expect(validateClaimPassword("long-enough",),).toBe("long-enough",);
  });
});

describe("claimSoloUser", () => {
  let db: Kysely<DB>;

  beforeAll(async () => {
    createLogger({ level: "warn", },);
    ({ db, } = await createTestDb());
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  async function reset(): Promise<void> {
    await db.deleteFrom("user_api_keys",).execute();
    await db.deleteFrom("sessions",).execute();
    await db.deleteFrom("actors",).execute();
    await db.deleteFrom("users",).execute();
  }

  async function insertUser(values: {
    id: string;
    username: string;
    role: UserRole;
    status?: UserStatus;
    displayName?: string;
    secretHash?: string | null;
  },): Promise<void> {
    await db.insertInto("users",).values({
      id: values.id,
      username: values.username,
      display_name: values.displayName ?? values.username,
      role: values.role,
      status: values.status ?? UserStatus.Active,
      secret_hash: values.secretHash ?? null,
      settings: "{}",
    },).execute();
  }

  test("claims solo user in place (id preserved, password/role changed, sessions revoked, provider keys preserved by default)", async () => {
    await reset();
    await insertUser({ id: "solo-1", username: "demo", role: UserRole.Solo, displayName: "Demo User", },);
    await db.insertInto("sessions",).values({
      id: "sess-1",
      user_id: "solo-1",
      secret_hash: "h1",
      expires_at: new Date(Date.now() + 60_000,).toISOString(),
    },).execute();

    await db.insertInto("user_api_keys",).values({
      id: "key-1",
      user_id: "solo-1",
      provider_name: "openai",
      api_key_encrypted: "enc",
    },).execute();

    await db.insertInto("actors",).values({
      id: "actor-other",
      actor_type: ActorType.Character,
      display_name: "Assistant",
    },).execute();

    const result = await claimSoloUser(db, {
      username: "alice",
      password: "correct horse",
      displayName: "Alice",
      demoUsername: "demo",
    },);

    expect(result,).toMatchObject({
      userId: "solo-1",
      username: "alice",
      displayName: "Alice",
      role: "admin",
      previousUsername: "demo",
      revokedSessions: 1,
      revokedApiKeys: 0,
      dryRun: false,
    },);

    const user = await db.selectFrom("users",).selectAll().where("id", "=", "solo-1",).executeTakeFirstOrThrow();
    expect(user.username,).toBe("alice",);
    expect(user.display_name,).toBe("Alice",);
    expect(user.role,).toBe(UserRole.Admin,);
    expect(user.secret_hash,).toBeString();
    expect(user.secret_hash,).not.toBe("correct horse",);
    expect(user.secret_hash?.startsWith("$argon2id$",),).toBe(true,);

    const actor = await db.selectFrom("actors",).selectAll().where("id", "=", "solo-1",).executeTakeFirstOrThrow();
    expect(actor.user_id,).toBe("solo-1",);
    expect(actor.owner_id,).toBe("solo-1",);
    expect(actor.display_name,).toBe("Alice",);

    const sessions = await db.selectFrom("sessions",).select("id",).where("user_id", "=", "solo-1",).execute();
    expect(sessions,).toHaveLength(0,);

    const apiKeys = await db.selectFrom("user_api_keys",).select(["id", "provider_name",],).where(
      "user_id",
      "=",
      "solo-1",
    )
      .execute();

    expect(apiKeys,).toHaveLength(1,);
    expect(apiKeys[0]?.provider_name,).toBe("openai",);

    const otherActor = await db.selectFrom("actors",).select("id",).where("id", "=", "actor-other",).executeTakeFirst();
    expect(otherActor?.id,).toBe("actor-other",);
  });

  test("dry-run reports planned changes and writes nothing", async () => {
    await reset();
    await insertUser({ id: "solo-1", username: "demo", role: UserRole.Solo, displayName: "Demo User", },);
    await db.insertInto("sessions",).values({
      id: "sess-1",
      user_id: "solo-1",
      secret_hash: "h1",
      expires_at: new Date(Date.now() + 60_000,).toISOString(),
    },).execute();

    await db.insertInto("user_api_keys",).values({
      id: "key-1",
      user_id: "solo-1",
      provider_name: "openai",
      api_key_encrypted: "enc",
    },).execute();

    const result = await claimSoloUser(db, {
      username: "alice",
      password: "long-enough",
      demoUsername: "demo",
      dryRun: true,
    },);

    expect(result,).toMatchObject({
      userId: "solo-1",
      username: "alice",
      previousUsername: "demo",
      revokedSessions: 1,
      revokedApiKeys: 0,
      dryRun: true,
    },);

    const user = await db.selectFrom("users",).select(["role", "username", "secret_hash",],).where("id", "=", "solo-1",)
      .executeTakeFirstOrThrow();

    expect(user.role,).toBe(UserRole.Solo,);
    expect(user.username,).toBe("demo",);
    expect(user.secret_hash,).toBeNull();
    const sessions = await db.selectFrom("sessions",).select("id",).where("user_id", "=", "solo-1",).execute();
    expect(sessions,).toHaveLength(1,);
    const apiKeys = await db.selectFrom("user_api_keys",).select("id",).where("user_id", "=", "solo-1",).execute();
    expect(apiKeys,).toHaveLength(1,);
  });

  test("--wipe-provider-keys deletes encrypted BYO provider keys", async () => {
    await reset();
    await insertUser({ id: "solo-1", username: "demo", role: UserRole.Solo, displayName: "Demo User", },);
    await db.insertInto("sessions",).values({
      id: "sess-1",
      user_id: "solo-1",
      secret_hash: "h1",
      expires_at: new Date(Date.now() + 60_000,).toISOString(),
    },).execute();

    await db.insertInto("user_api_keys",).values({
      id: "key-1",
      user_id: "solo-1",
      provider_name: "openai",
      api_key_encrypted: "enc",
    },).execute();

    const result = await claimSoloUser(db, {
      username: "alice",
      password: "long-enough",
      demoUsername: "demo",
      wipeProviderKeys: true,
    },);

    expect(result,).toMatchObject({
      userId: "solo-1",
      revokedSessions: 1,
      revokedApiKeys: 1,
      dryRun: false,
    },);

    const sessions = await db.selectFrom("sessions",).select("id",).where("user_id", "=", "solo-1",).execute();
    expect(sessions,).toHaveLength(0,);
    const apiKeys = await db.selectFrom("user_api_keys",).select("id",).where("user_id", "=", "solo-1",).execute();
    expect(apiKeys,).toHaveLength(0,);
  });

  test("dry-run with --wipe-provider-keys reports planned wipe and deletes nothing", async () => {
    await reset();
    await insertUser({ id: "solo-1", username: "demo", role: UserRole.Solo, },);
    await db.insertInto("sessions",).values({
      id: "sess-1",
      user_id: "solo-1",
      secret_hash: "h1",
      expires_at: new Date(Date.now() + 60_000,).toISOString(),
    },).execute();

    await db.insertInto("user_api_keys",).values({
      id: "key-1",
      user_id: "solo-1",
      provider_name: "openai",
      api_key_encrypted: "enc",
    },).execute();

    const result = await claimSoloUser(db, {
      username: "alice",
      password: "long-enough",
      demoUsername: "demo",
      dryRun: true,
      wipeProviderKeys: true,
    },);

    expect(result,).toMatchObject({
      userId: "solo-1",
      revokedSessions: 1,
      revokedApiKeys: 1,
      dryRun: true,
    },);

    const user = await db.selectFrom("users",).select(["role", "username",],).where("id", "=", "solo-1",)
      .executeTakeFirstOrThrow();

    expect(user.role,).toBe(UserRole.Solo,);
    expect(user.username,).toBe("demo",);
    const sessions = await db.selectFrom("sessions",).select("id",).where("user_id", "=", "solo-1",).execute();
    expect(sessions,).toHaveLength(1,);
    const apiKeys = await db.selectFrom("user_api_keys",).select("id",).where("user_id", "=", "solo-1",).execute();
    expect(apiKeys,).toHaveLength(1,);
  });

  test("selects explicit --user-id and rejects non-solo target", async () => {
    await reset();
    await insertUser({ id: "solo-a", username: "demo1", role: UserRole.Solo, },);
    await insertUser({ id: "solo-b", username: "demo2", role: UserRole.Solo, },);
    await insertUser({ id: "admin-1", username: "admin", role: UserRole.Admin, },);

    const result = await claimSoloUser(db, {
      username: "owner",
      password: "long-enough",
      userId: "solo-b",
      demoUsername: "demo",
    },);

    expect(result.userId,).toBe("solo-b",);

    await reset();
    await insertUser({ id: "solo-a", username: "demo", role: UserRole.Solo, },);
    await insertUser({ id: "admin-1", username: "admin", role: UserRole.Admin, },);
    await expect(claimSoloUser(db, {
      username: "owner",
      password: "long-enough",
      userId: "admin-1",
      demoUsername: "demo",
    },),).rejects.toThrow(/not an active solo user/,);

    await expect(claimSoloUser(db, {
      username: "owner",
      password: "long-enough",
      userId: "missing",
      demoUsername: "demo",
    },),).rejects.toThrow(/No user found for --user-id/,);
  });

  test("refuses when no active solo user exists", async () => {
    await reset();
    await insertUser({ id: "admin-1", username: "admin", role: UserRole.Admin, },);
    await expect(claimSoloUser(db, {
      username: "alice",
      password: "long-enough",
      demoUsername: "demo",
    },),).rejects.toThrow(/No active solo user found/,);
  });

  test("refuses ambiguous solo users unless demo username matches exactly one", async () => {
    await reset();
    await insertUser({ id: "solo-a", username: "demo", role: UserRole.Solo, },);
    await insertUser({ id: "solo-b", username: "other", role: UserRole.Solo, },);

    const claimed = await claimSoloUser(db, {
      username: "owner",
      password: "long-enough",
      demoUsername: "demo",
    },);

    expect(claimed.userId,).toBe("solo-a",);

    await reset();
    await insertUser({ id: "solo-a", username: "demo1", role: UserRole.Solo, },);
    await insertUser({ id: "solo-b", username: "demo2", role: UserRole.Solo, },);
    await expect(claimSoloUser(db, {
      username: "owner",
      password: "long-enough",
      demoUsername: "demo",
    },),).rejects.toThrow(/Ambiguous solo users/,);
  });

  test("refuses taken username", async () => {
    await reset();
    await insertUser({ id: "solo-1", username: "demo", role: UserRole.Solo, },);
    await insertUser({ id: "user-2", username: "alice", role: UserRole.User, },);
    await expect(claimSoloUser(db, {
      username: "alice",
      password: "long-enough",
      demoUsername: "demo",
    },),).rejects.toThrow(/already taken/,);

    const solo = await db.selectFrom("users",).select(["role", "username",],).where("id", "=", "solo-1",)
      .executeTakeFirstOrThrow();

    expect(solo.role,).toBe(UserRole.Solo,);
    expect(solo.username,).toBe("demo",);
  });

  test("allows claiming while keeping the same username", async () => {
    await reset();
    await insertUser({ id: "solo-1", username: "demo", role: UserRole.Solo, },);
    const result = await claimSoloUser(db, {
      username: "demo",
      password: "long-enough",
      demoUsername: "demo",
      role: "admin",
    },);

    expect(result.previousUsername,).toBe("demo",);
    expect(result.username,).toBe("demo",);
    const user = await db.selectFrom("users",).select(["role", "secret_hash",],).where("id", "=", "solo-1",)
      .executeTakeFirstOrThrow();

    expect(user.role,).toBe(UserRole.Admin,);
    expect(user.secret_hash?.startsWith("$argon2id$",),).toBe(true,);
  });

  test("runClaimSoloCli returns 2 when the password env var is missing", async () => {
    const code = await runClaimSoloCli([
      "--username",
      "alice",
      "--password-env",
      "LOOP_LORE_TEST_MISSING_PASSWORD",
    ],);

    expect(code,).toBe(2,);
  });

  test("runClaimSoloCli dry-run prints the JSON result for a solo user", async () => {
    await reset();
    await insertUser({ id: "solo-1", username: "demo", role: UserRole.Solo, },);
    const scratch = join(import.meta.dir, "..", "..", ".tmp",);
    mkdirSync(scratch, { recursive: true, },);
    const stateDir = mkdtempSync(join(scratch, "claim-cli-",),);
    const prevStateDir = process.env.LOOP_LORE_STATE_DIR;
    const prevInstance = process.env.LOOP_LORE_INSTANCE;
    const prevPassword = process.env.LOOP_LORE_TEST_CLAIM_PW;
    process.env.LOOP_LORE_STATE_DIR = stateDir;
    process.env.LOOP_LORE_INSTANCE = "claim-cli-test";
    process.env.LOOP_LORE_TEST_CLAIM_PW = "long-enough";
    setTestDatabase(db,);
    const out: string[] = [];
    const err: string[] = [];
    const origOut = process.stdout.write;
    const origErr = process.stderr.write;
    process.stdout.write = ((chunk: string | Uint8Array,) => {
      out.push(String(chunk,),);
      return true;
    }) as typeof process.stdout.write;

    process.stderr.write = ((chunk: string | Uint8Array,) => {
      err.push(String(chunk,),);
      return true;
    }) as typeof process.stderr.write;

    try {
      const code = await runClaimSoloCli([
        "--username",
        "alice",
        "--password-env",
        "LOOP_LORE_TEST_CLAIM_PW",
        "--dry-run",
        "--json",
      ],);

      expect(code,).toBe(0,);
      expect(out.join("",),).toContain('"dryRun":true',);
      expect(out.join("",),).toContain('"userId":"solo-1"',);
      expect(err.join("",),).not.toContain("error:",);
    } finally {
      process.stdout.write = origOut;
      process.stderr.write = origErr;
      setTestDatabase(null,);
      if (prevStateDir === undefined) { delete process.env.LOOP_LORE_STATE_DIR; }
      else {
        process.env.LOOP_LORE_STATE_DIR = prevStateDir;
      }

      if (prevInstance === undefined) { delete process.env.LOOP_LORE_INSTANCE; }
      else {
        process.env.LOOP_LORE_INSTANCE = prevInstance;
      }

      if (prevPassword === undefined) { delete process.env.LOOP_LORE_TEST_CLAIM_PW; }
      else {
        process.env.LOOP_LORE_TEST_CLAIM_PW = prevPassword;
      }

      rmSync(stateDir, { recursive: true, force: true, },);
    }
  });
});

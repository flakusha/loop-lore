// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { initSmk, } from "../../crypto/smk";
import { UserRole, UserStatus, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import type { RateLimiter, } from "../../middleware/rate-limit";
import { createTestDb, } from "../../test-utils/create-test-db";
import { clearSmk, } from "../../test-utils/encryption";
import { createClaimSoloLimiter, handleClaimSolo, resetClaimSoloRateLimiter, } from "./claim-solo";

beforeEach(async () => {
  await clearSmk();
  resetClaimSoloRateLimiter();
},);

let db: Kysely<DB>;
let limiter: RateLimiter;

function makeConfig(): Config {
  return {
    auth: {
      required: true,
      registrationOpen: false,
      sessionTimeoutHours: 24,
      maxSessionsPerUser: 10,
      demoUsername: "demo",
      demoAutoSetup: false,
      jwtSecret: "test-jwt-secret",
      jwtExpiresIn: 86_400,
    },
    encryption: { enabled: false, },
  } as unknown as Config;
}

function makeRequest(body: unknown,): Request {
  return new Request("http://localhost/api/auth/claim-solo", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept": "application/json", },
    body: JSON.stringify(body,),
  },);
}

beforeAll(async () => {
  createLogger({ level: "silent", console: false, },);
  await initSmk({ required: false, compressThreshold: 128, compressAlgorithm: "gzip", },);
  const created = await createTestDb();
  db = created.db;
  limiter = createClaimSoloLimiter();
},);

afterAll(async () => {
  limiter.destroy();
  await db.destroy();
},);

async function reset(): Promise<void> {
  await db.deleteFrom("user_api_keys",).execute();
  await db.deleteFrom("sessions",).execute();
  await db.deleteFrom("actors",).execute();
  await db.deleteFrom("users",).execute();
}

async function insertSolo(): Promise<void> {
  await db.insertInto("users",).values({
    id: "solo-1",
    username: "demo",
    display_name: "Demo",
    role: UserRole.Solo,
    status: UserStatus.Active,
    secret_hash: null,
    settings: "{}",
  },).execute();

  await db.insertInto("actors",).values({
    id: "solo-1",
    user_id: "solo-1",
    owner_id: "solo-1",
    actor_type: "user",
    display_name: "Demo",
    agent_type: "none",
    settings: "{}",
  },).execute();
}

describe("handleClaimSolo", () => {
  test("rejects non-loopback request (no remote takeover)", async () => {
    await reset();
    await insertSolo();
    const res = await handleClaimSolo(
      makeRequest({ username: "admin", password: "password123", },),
      db,
      makeConfig(),
      undefined,
      "203.0.113.9",
      limiter,
    );
    expect(res.status,).toBe(403,);
    const row = await db.selectFrom("users",).select(["role", "secret_hash",],).where("id", "=", "solo-1",)
      .executeTakeFirstOrThrow();
    expect(row.role,).toBe(UserRole.Solo,);
    expect(row.secret_hash,).toBeNull();
  });

  test("claims active solo user from loopback and revokes sessions/keys", async () => {
    await reset();
    await insertSolo();
    await db.insertInto("sessions",).values({
      id: "s1",
      user_id: "solo-1",
      secret_hash: "h1",
      expires_at: new Date(Date.now() + 60_000,).toISOString(),
    },).execute();
    await db.insertInto("user_api_keys",).values({
      user_id: "solo-1",
      provider_name: "openai",
      api_key_encrypted: "enc",
    },).execute();

    const res = await handleClaimSolo(
      makeRequest({ username: "alice", password: "password123", },),
      db,
      makeConfig(),
      undefined,
      "127.0.0.1",
      limiter,
    );
    expect(res.status,).toBe(200,);
    const body = await res.json() as Record<string, unknown>;
    expect(body["ok"],).toBe(true,);
    expect(body["username"],).toBe("alice",);
    expect(body["role"],).toBe("admin",);
    expect(body["revokedSessions"],).toBe(1,);
    expect(body["revokedApiKeys"],).toBe(1,);

    const row = await db.selectFrom("users",).select(["username", "role", "secret_hash",],).where("id", "=", "solo-1",)
      .executeTakeFirstOrThrow();
    expect(row.username,).toBe("alice",);
    expect(row.role,).toBe(UserRole.Admin,);
    expect(typeof row.secret_hash,).toBe("string",);
    expect((await db.selectFrom("sessions",).selectAll().where("user_id", "=", "solo-1",).execute()).length,).toBe(0,);
    expect((await db.selectFrom("user_api_keys",).selectAll().where("user_id", "=", "solo-1",).execute()).length,).toBe(
      0,
    );
  });

  test("returns 400 when no active solo user exists", async () => {
    await reset();
    const res = await handleClaimSolo(
      makeRequest({ username: "alice", password: "password123", },),
      db,
      makeConfig(),
      undefined,
      "127.0.0.1",
      limiter,
    );
    expect(res.status,).toBe(400,);
  });

  test("rejects bad password", async () => {
    await reset();
    await insertSolo();
    const res = await handleClaimSolo(
      makeRequest({ username: "alice", password: "short", },),
      db,
      makeConfig(),
      undefined,
      "::1",
      limiter,
    );
    expect(res.status,).toBe(400,);
  });
});

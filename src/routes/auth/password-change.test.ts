// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Self-service password change + factor deletion through the mounted
 * protected barrel: wrong current password answers 401, success revokes
 * every other session while keeping the current one, own factor deletes,
 * foreign factor is a uniform 404.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { hashPassword, verifyPassword, } from "../../auth/password";
import { FactorKind, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { authProtectedRoutes, } from "./index";
import { createPasswordChangeLimiter, } from "./shared";

const CURRENT_SESSION = "current-session";
const OTHER_SESSION = "other-session";

let fixture: TestDb | undefined;
let db: Kysely<DB>;

/** Minimal request-handling surface shared by the mounted test app. */
type TestApp = { handle(request: Request,): Promise<Response> };

/** Mount the protected barrel for `userId`/`sessionId` with an isolated limiter. */
function identifiedApp(userId: string, sessionId: string,): TestApp {
  return new Elysia()
    .derive(() => ({ userId, sessionId, userRole: "user", }))
    .use(authProtectedRoutes({
      database: db,
      config: {} as never,
      limiters: { passwordChangeLimiter: createPasswordChangeLimiter(), },
    }, "/api",),);
}

/** Seed a user holding `password` plus the given session ids. */
async function seedUser(userId: string, password: string, sessionIds: string[],): Promise<void> {
  await db.insertInto("users",).values({
    id: userId,
    username: userId,
    display_name: userId,
    secret_hash: await hashPassword(password,),
    email: `${userId}@example.com`,
    role: "user",
    status: "active",
    settings: "{}",
  },).execute();

  for (const id of sessionIds) {
    await db.insertInto("sessions",).values({
      id,
      user_id: userId,
      secret_hash: `jwt:${id}`,
      ip: null,
      user_agent: null,
      expires_at: new Date(Date.now() + 3_600_000,).toISOString(),
    },).execute();
  }
}

/** Seed one factor owned by `userId`. */
async function seedFactor(factorId: string, userId: string,): Promise<void> {
  await db.insertInto("auth_factors",).values({
    id: factorId,
    user_id: userId,
    kind: FactorKind.Totp,
    target: null,
    created_at: Date.now(),
    verified_at: null,
    totp_secret_encrypted: null,
    totp_last_step: null,
  },).execute();
}

/** POST a JSON body to `path` through the mounted app. */
function post(app: TestApp, path: string, body: unknown,): Promise<Response> {
  return app.handle(
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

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

describe("POST /auth/password/change", () => {
  test("happy path replaces the password and revokes other sessions only", async () => {
    await seedUser("change-user", "old-password", [CURRENT_SESSION, OTHER_SESSION,],);
    const app = identifiedApp("change-user", CURRENT_SESSION,);

    const res = await post(app, "/api/auth/password/change", {
      currentPassword: "old-password",
      newPassword: "new-password",
    },);

    expect(res.status,).toBe(200,);
    expect(await res.json(),).toEqual(expect.objectContaining({ ok: true, },),);

    const user = await db.selectFrom("users",).select("secret_hash",)
      .where("id", "=", "change-user",).executeTakeFirst();

    expect(await verifyPassword("new-password", user?.secret_hash ?? "",),).toBe(true,);
    expect(await verifyPassword("old-password", user?.secret_hash ?? "",),).toBe(false,);

    const sessions = await db.selectFrom("sessions",).select("id",)
      .where("user_id", "=", "change-user",).execute();

    expect(sessions.map((s,) => s.id),).toEqual([CURRENT_SESSION,],);
  });

  test("wrong current password answers 401 and changes nothing", async () => {
    await seedUser("wrong-user", "old-password", [CURRENT_SESSION, OTHER_SESSION,],);
    const app = identifiedApp("wrong-user", CURRENT_SESSION,);

    const res = await post(app, "/api/auth/password/change", {
      currentPassword: "not-the-password",
      newPassword: "new-password",
    },);

    expect(res.status,).toBe(401,);

    const user = await db.selectFrom("users",).select("secret_hash",)
      .where("id", "=", "wrong-user",).executeTakeFirst();

    expect(await verifyPassword("old-password", user?.secret_hash ?? "",),).toBe(true,);

    const sessions = await db.selectFrom("sessions",).select("id",)
      .where("user_id", "=", "wrong-user",).execute();

    expect(sessions,).toHaveLength(2,);
  });

  test("unauthenticated change answers 401", async () => {
    await seedUser("anon-user", "old-password", [CURRENT_SESSION,],);
    const app = new Elysia().use(authProtectedRoutes({ database: db, config: {} as never, }, "/api",),);

    const res = await post(app, "/api/auth/password/change", {
      currentPassword: "old-password",
      newPassword: "new-password",
    },);

    expect(res.status,).toBe(401,);
  });
});

describe("DELETE /auth/factors/:factorId", () => {
  test("own factor deletes", async () => {
    await seedUser("factor-owner", "old-password", [CURRENT_SESSION,],);
    await seedFactor("own-factor", "factor-owner",);
    const app = identifiedApp("factor-owner", CURRENT_SESSION,);

    const res = await app.handle(new Request("http://localhost/api/auth/factors/own-factor", { method: "DELETE", },),);

    expect(res.status,).toBe(200,);
    expect(await res.json(),).toEqual(expect.objectContaining({ ok: true, },),);

    const row = await db.selectFrom("auth_factors",).select("id",)
      .where("id", "=", "own-factor",).executeTakeFirst();

    expect(row,).toBeUndefined();
  });

  test("foreign factor answers uniform 404 and survives", async () => {
    await seedUser("factor-owner", "old-password", [CURRENT_SESSION,],);
    await seedUser("someone-else", "old-password", [],);
    await seedFactor("foreign-factor", "someone-else",);
    const app = identifiedApp("factor-owner", CURRENT_SESSION,);

    const res = await app.handle(
      new Request("http://localhost/api/auth/factors/foreign-factor", { method: "DELETE", },),
    );

    expect(res.status,).toBe(404,);

    const row = await db.selectFrom("auth_factors",).select("id",)
      .where("id", "=", "foreign-factor",).executeTakeFirst();

    expect(row?.id,).toBe("foreign-factor",);
  });
});

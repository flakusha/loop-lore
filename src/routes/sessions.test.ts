/**
 * Tests for sessions routes — list, detail, delete (force-logout)
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import crypto from "node:crypto";
import { verifyJwt, } from "../auth/jwt";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { uid, } from "../utils";
import { sessionsRoutes, } from "./sessions";
import { switchSessionRoutes, } from "./sessions-switch";

/**
 * @param db
 * @param userId
 * @param userRole
 * @param sessionId
 */
function createApp(
  db: Kysely<DB>,
  userId: string | null,
  userRole: string | null = "solo",
  sessionId: string | null = null,
): Elysia {
  const config = {
    auth: { jwtSecret: "test-jwt-secret", jwtExpiresIn: 86_400, },
  } as unknown as Config;

  return new Elysia({ name: "test-sessions", },)
    .derive(() => ({ userId, userRole, sessionId, }))
    .use(sessionsRoutes({ database: db, },),)
    .use(switchSessionRoutes({ database: db, config, },),) as unknown as Elysia;
}

/**
 * @param token
 */
function tokenHash(token: string,): string {
  return crypto.createHash("sha256",).update(token,).digest("hex",);
}

/**
 * A Kysely facade whose session queries always reject, to exercise the
 * list handler's failure path.
 * @param db
 * @returns a Kysely-like object that fails every SELECT
 */
function createFailingDb(db: Kysely<DB>,): Kysely<DB> {
  const builder: Record<string, unknown> = {};
  const chain = new Proxy(builder, {
    get: (_target, prop: string,) => {
      if (prop === "execute" || prop === "executeTakeFirst") {
        return () => Promise.reject(new Error("db down",),);
      }

      return () => chain;
    },
  },);

  return new Proxy(db, {
    get: (target, prop: string,) => {
      if (prop === "selectFrom") { return () => chain; }
      return Reflect.get(target, prop, target,);
    },
  },) as unknown as Kysely<DB>;
}

describe("sessionsRoutes", () => {
  let db: Kysely<DB>;
  const userId = uid();
  const otherUserId = uid();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());

    await db
      .insertInto("users",)
      .values([
        {
          id: userId,
          username: `user-${userId}`,
          display_name: "Test User",
          role: "user",
          status: "active",
          settings: "{}",
        },
        {
          id: otherUserId,
          username: `user-${otherUserId}`,
          display_name: "Other User",
          role: "user",
          status: "active",
          settings: "{}",
        },
      ],)
      .execute();
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  // ── GET /api/sessions ──────────────────────────────────────

  test("GET /api/sessions returns 401 without userId", async () => {
    const app = createApp(db, null,);
    const res = await app.handle(new Request("http://localhost/api/sessions",),);
    expect(res.status,).toBe(401,);
  });

  test("GET /api/sessions returns user's own sessions", async () => {
    const sessionId1 = uid();
    const sessionId2 = uid();
    await db
      .insertInto("sessions",)
      .values([
        {
          id: sessionId1,
          user_id: userId,
          secret_hash: tokenHash("token-1",),
          ip: "127.0.0.1",
          user_agent: "TestAgent/1.0",
          expires_at: new Date(Date.now() + 86_400_000,).toISOString(),
        },
        {
          id: sessionId2,
          user_id: userId,
          secret_hash: tokenHash("token-2",),
          ip: "127.0.0.2",
          user_agent: "TestAgent/2.0",
          expires_at: new Date(Date.now() + 86_400_000,).toISOString(),
        },
      ],)
      .execute();

    const app = createApp(db, userId, "user", sessionId1,);
    const res = await app.handle(new Request("http://localhost/api/sessions",),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { data: Record<string, unknown>[]; pagination: { total: number } };
    expect(body.data,).toHaveLength(2,);
    expect(body.pagination.total,).toBe(2,);

    const current = body.data.find((s,) => s.isCurrent === true);
    expect(current,).toBeDefined();
    expect(current!.id,).toBe(sessionId1,);

    const other = body.data.find((s,) => s.id === sessionId2);
    expect(other!.isCurrent,).toBe(false,);

    // secret_hash must NOT be exposed
    for (const s of body.data) {
      expect(s.secret_hash,).toBeUndefined();
      expect(s.tokenHash,).toBeUndefined();
    }
  });

  test("GET /api/sessions does not include other users' sessions", async () => {
    const otherSessionId = uid();
    await db
      .insertInto("sessions",)
      .values({
        id: otherSessionId,
        user_id: otherUserId,
        secret_hash: tokenHash("other-token",),
        ip: "127.0.0.3",
        user_agent: "OtherAgent",
        expires_at: new Date(Date.now() + 86_400_000,).toISOString(),
      },)
      .execute();

    const app = createApp(db, userId, "user",);
    const res = await app.handle(new Request("http://localhost/api/sessions",),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { data: Record<string, unknown>[] };
    const ids = body.data.map((s,) => s.id as string);
    expect(ids,).not.toContain(otherSessionId,);
  });

  test("GET /api/sessions admin sees all sessions", async () => {
    const adminId = uid();
    await db
      .insertInto("users",)
      .values({
        id: adminId,
        username: `admin-${adminId}`,
        display_name: "Admin",
        role: "admin",
        status: "active",
        settings: "{}",
      },)
      .execute();

    const app = createApp(db, adminId, "admin",);
    const res = await app.handle(new Request("http://localhost/api/sessions",),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { data: Record<string, unknown>[] };
    // Should see sessions from multiple users
    const userIds = new Set(body.data.map((s,) => s.userId as string),);
    expect(userIds.size,).toBeGreaterThan(1,);
  });

  // ── GET /api/sessions/:id ──────────────────────────────────

  test("GET /api/sessions/:id returns session detail", async () => {
    const sessionId = uid();
    await db
      .insertInto("sessions",)
      .values({
        id: sessionId,
        user_id: userId,
        secret_hash: tokenHash("detail-token",),
        ip: "127.0.0.1",
        user_agent: "DetailAgent",
        expires_at: new Date(Date.now() + 86_400_000,).toISOString(),
      },)
      .execute();

    const app = createApp(db, userId, "user", sessionId,);
    const res = await app.handle(new Request(`http://localhost/api/sessions/${sessionId}`,),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as {
      id: string;
      userId: string;
      ip: string;
      isCurrent: boolean;
      secret_hash?: string;
    };

    expect(body.id,).toBe(sessionId,);
    expect(body.userId,).toBe(userId,);
    expect(body.ip,).toBe("127.0.0.1",);
    expect(body.isCurrent,).toBe(true,);
    expect(body.secret_hash,).toBeUndefined();
  });

  test("GET /api/sessions/:id returns 404 for other user's session", async () => {
    const otherSessionId = uid();
    await db
      .insertInto("sessions",)
      .values({
        id: otherSessionId,
        user_id: otherUserId,
        secret_hash: tokenHash("other-detail-token",),
        ip: "127.0.0.3",
        user_agent: "OtherDetail",
        expires_at: new Date(Date.now() + 86_400_000,).toISOString(),
      },)
      .execute();

    const app = createApp(db, userId, "user",);
    const res = await app.handle(new Request(`http://localhost/api/sessions/${otherSessionId}`,),);
    expect(res.status,).toBe(404,);
  });

  test("GET /api/sessions/:id admin can view any session", async () => {
    const adminId = uid();
    const adminSessionId = uid();
    await db
      .insertInto("users",)
      .values({
        id: adminId,
        username: `admin-${adminId}`,
        display_name: "Admin",
        role: "admin",
        status: "active",
        settings: "{}",
      },)
      .execute();

    const targetSessionId = uid();
    await db
      .insertInto("sessions",)
      .values([
        {
          id: adminSessionId,
          user_id: adminId,
          secret_hash: tokenHash("admin-token",),
          ip: "127.0.0.1",
          user_agent: "AdminAgent",
          expires_at: new Date(Date.now() + 86_400_000,).toISOString(),
        },
        {
          id: targetSessionId,
          user_id: otherUserId,
          secret_hash: tokenHash("target-token",),
          ip: "127.0.0.3",
          user_agent: "TargetAgent",
          expires_at: new Date(Date.now() + 86_400_000,).toISOString(),
        },
      ],)
      .execute();

    const app = createApp(db, adminId, "admin", adminSessionId,);
    const res = await app.handle(new Request(`http://localhost/api/sessions/${targetSessionId}`,),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { id: string; userId: string };
    expect(body.id,).toBe(targetSessionId,);
    expect(body.userId,).toBe(otherUserId,);
  });

  test("GET /api/sessions/:id returns 404 for nonexistent session", async () => {
    const app = createApp(db, userId, "user",);
    const res = await app.handle(new Request("http://localhost/api/sessions/nonexistent-id",),);
    expect(res.status,).toBe(404,);
  });

  // ── DELETE /api/sessions/:id ───────────────────────────────

  test("DELETE /api/sessions/:id deletes a session", async () => {
    const targetSessionId = uid();
    await db
      .insertInto("sessions",)
      .values({
        id: targetSessionId,
        user_id: userId,
        secret_hash: tokenHash("delete-token",),
        ip: "127.0.0.1",
        user_agent: "DeleteAgent",
        expires_at: new Date(Date.now() + 86_400_000,).toISOString(),
      },)
      .execute();

    const app = createApp(db, userId, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/sessions/${targetSessionId}`, { method: "DELETE", },),
    );

    expect(res.status,).toBe(204,);

    const session = await db
      .selectFrom("sessions",)
      .select("id",)
      .where("id", "=", targetSessionId,)
      .executeTakeFirst();

    expect(session,).toBeUndefined();
  });

  test("DELETE /api/sessions/:id cannot delete current session", async () => {
    const currentSessionId = uid();
    await db
      .insertInto("sessions",)
      .values({
        id: currentSessionId,
        user_id: userId,
        secret_hash: tokenHash("current-token",),
        ip: "127.0.0.1",
        user_agent: "CurrentAgent",
        expires_at: new Date(Date.now() + 86_400_000,).toISOString(),
      },)
      .execute();

    const app = createApp(db, userId, "user", currentSessionId,);
    const res = await app.handle(
      new Request(`http://localhost/api/sessions/${currentSessionId}`, { method: "DELETE", },),
    );

    expect(res.status,).toBe(400,);
    const body = (await res.json()) as { error: string };
    expect(body.error,).toContain("current session",);
  });

  test("DELETE /api/sessions/:id returns 404 for other user's session", async () => {
    const otherSessionId = uid();
    await db
      .insertInto("sessions",)
      .values({
        id: otherSessionId,
        user_id: otherUserId,
        secret_hash: tokenHash("protect-token",),
        ip: "127.0.0.3",
        user_agent: "ProtectAgent",
        expires_at: new Date(Date.now() + 86_400_000,).toISOString(),
      },)
      .execute();

    const app = createApp(db, userId, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/sessions/${otherSessionId}`, { method: "DELETE", },),
    );

    expect(res.status,).toBe(404,);
  });

  test("DELETE /api/sessions/:id admin can delete any session", async () => {
    const adminId = uid();
    const adminSessionId = uid();
    await db
      .insertInto("users",)
      .values({
        id: adminId,
        username: `admin-${adminId}`,
        display_name: "Admin",
        role: "admin",
        status: "active",
        settings: "{}",
      },)
      .execute();

    const targetSessionId = uid();
    await db
      .insertInto("sessions",)
      .values([
        {
          id: adminSessionId,
          user_id: adminId,
          secret_hash: tokenHash("admin-del-token",),
          ip: "127.0.0.1",
          user_agent: "AdminDelAgent",
          expires_at: new Date(Date.now() + 86_400_000,).toISOString(),
        },
        {
          id: targetSessionId,
          user_id: otherUserId,
          secret_hash: tokenHash("target-del-token",),
          ip: "127.0.0.3",
          user_agent: "TargetDelAgent",
          expires_at: new Date(Date.now() + 86_400_000,).toISOString(),
        },
      ],)
      .execute();

    const app = createApp(db, adminId, "admin", adminSessionId,);
    const res = await app.handle(
      new Request(`http://localhost/api/sessions/${targetSessionId}`, { method: "DELETE", },),
    );

    expect(res.status,).toBe(204,);

    const session = await db
      .selectFrom("sessions",)
      .select("id",)
      .where("id", "=", targetSessionId,)
      .executeTakeFirst();

    expect(session,).toBeUndefined();
  });

  test("DELETE /api/sessions/:id returns 404 for nonexistent session", async () => {
    const app = createApp(db, userId, "user",);
    const res = await app.handle(
      new Request("http://localhost/api/sessions/nonexistent-id", { method: "DELETE", },),
    );

    expect(res.status,).toBe(404,);
  });

  test("POST /api/sessions/:id/switch returns 401 without userId", async () => {
    const app = createApp(db, null,);
    const res = await app.handle(
      new Request("http://localhost/api/sessions/x/switch", { method: "POST", },),
    );

    expect(res.status,).toBe(401,);
  });

  test("POST /api/sessions/:id/switch rotates cookie and touches last_activity", async () => {
    const currentId = uid();
    const targetId = uid();
    const staleActivity = new Date(Date.now() - 60_000,).toISOString();
    await db
      .insertInto("sessions",)
      .values([
        {
          id: currentId,
          user_id: userId,
          secret_hash: tokenHash("current-token",),
          ip: "127.0.0.1",
          user_agent: "TestAgent",
          last_activity: staleActivity,
          expires_at: new Date(Date.now() + 86_400_000,).toISOString(),
        },
        {
          id: targetId,
          user_id: userId,
          secret_hash: tokenHash("target-token",),
          ip: "127.0.0.1",
          user_agent: "TestAgent",
          last_activity: staleActivity,
          expires_at: new Date(Date.now() + 86_400_000,).toISOString(),
        },
      ],)
      .execute();

    const app = createApp(db, userId, "user", currentId,);
    const res = await app.handle(
      new Request(`http://localhost/api/sessions/${targetId}/switch`, { method: "POST", },),
    );

    expect(res.status,).toBe(200,);
    const setCookie = res.headers.get("Set-Cookie",) ?? "";
    const token = setCookie.split(";",).at(0,)?.split("=",).at(1,) ?? "";
    expect(token.length,).toBeGreaterThan(0,);
    const verified = await verifyJwt({ secret: "test-jwt-secret", token, },);
    expect(verified.valid,).toBe(true,);
    if (verified.valid) { expect(verified.payload.sid,).toBe(targetId,); }
    const row = await db.selectFrom("sessions",).select("last_activity",).where("id", "=", targetId,)
      .executeTakeFirstOrThrow();

    expect(Date.parse(row.last_activity as string,),).toBeGreaterThan(Date.parse(staleActivity,),);
  });

  test("POST /api/sessions/:id/switch returns 404 for another user's session", async () => {
    const foreignId = uid();
    await db
      .insertInto("sessions",)
      .values([{
        id: foreignId,
        user_id: otherUserId,
        secret_hash: tokenHash("foreign-token",),
        ip: "127.0.0.1",
        user_agent: "TestAgent",
        expires_at: new Date(Date.now() + 86_400_000,).toISOString(),
      },],)
      .execute();

    const app = createApp(db, userId, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/sessions/${foreignId}/switch`, { method: "POST", },),
    );

    expect(res.status,).toBe(404,);
  });

  test("GET /api/sessions answers 500 when the session query fails", async () => {
    const app = createApp(createFailingDb(db,), userId, "user",);
    const res = await app.handle(new Request("http://localhost/api/sessions",),);

    expect(res.status,).toBe(500,);
  });

  test("POST /api/sessions/:id/switch returns 410 for expired session and deletes it", async () => {
    const staleId = uid();
    await db
      .insertInto("sessions",)
      .values([{
        id: staleId,
        user_id: userId,
        secret_hash: tokenHash("stale-token",),
        ip: "127.0.0.1",
        user_agent: "TestAgent",
        expires_at: new Date(Date.now() - 60_000,).toISOString(),
      },],)
      .execute();

    const app = createApp(db, userId, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/sessions/${staleId}/switch`, { method: "POST", },),
    );

    expect(res.status,).toBe(410,);
    const row = await db.selectFrom("sessions",).select("id",).where("id", "=", staleId,).executeTakeFirst();
    expect(row,).toBeUndefined();
  });
});

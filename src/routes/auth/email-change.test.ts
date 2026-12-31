// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Authenticated email (recovery-contact) change through the mounted
 * protected barrel: request issues + delivers a change_email token bound to
 * the pending address, confirm swaps users.email and consumes the token.
 * Hermetic SQLite, stub bridge, isolated limiter.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import type { MessageBridge, } from "../../integrations/bridge";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { authProtectedRoutes, } from "./index";
import { createEmailChangeLimiter, } from "./shared";

const SESSION = "session-1";

let fixture: TestDb | undefined;
let db: Kysely<DB>;
let messages: { to: string; body: string }[] = [];

/** Minimal request-handling surface shared by the mounted test app. */
type TestApp = { handle(request: Request,): Promise<Response> };

/** Bridge stub recording every delivered message. */
function createBridge(): MessageBridge {
  messages = [];
  return {
    send: async (to: string, message: { body: string; id: string },) => {
      messages.push({ to, body: message.body, },);
      return { ok: true, adapter: "email", id: message.id, idempotencyKey: message.id, };
    },
  } as unknown as MessageBridge;
}

/** Mount the protected barrel for `userId` with an isolated limiter + stub bridge. */
function identifiedApp(userId: string, bridge: MessageBridge,): TestApp {
  return new Elysia()
    .derive(() => ({ userId, sessionId: SESSION, userRole: "user", }))
    .use(authProtectedRoutes({
      database: db,
      config: {} as never,
      bridge,
      limiters: { emailChangeLimiter: createEmailChangeLimiter(), },
    }, "/api",),);
}

/** Mount the protected barrel with no session identity. */
function anonymousApp(bridge: MessageBridge,): TestApp {
  return new Elysia().use(authProtectedRoutes({
    database: db,
    config: {} as never,
    bridge,
    limiters: { emailChangeLimiter: createEmailChangeLimiter(), },
  }, "/api",),);
}

/** Seed a user with the given current recovery email. */
async function seedUser(userId: string, email: string,): Promise<void> {
  await db.insertInto("users",).values({
    id: userId,
    username: userId,
    display_name: userId,
    secret_hash: "seed",
    email,
    role: "user",
    status: "active",
    settings: "{}",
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

/** Read a user's email + verification stamp. */
async function readUser(userId: string,) {
  return db.selectFrom("users",).select(["email", "email_verified_at",],)
    .where("id", "=", userId,).executeTakeFirst();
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

describe("POST /auth/email/change/request + confirm", () => {
  test("request delivers to the new address, confirm swaps + verifies + consumes", async () => {
    await seedUser("owner", "old@example.com",);
    const app = identifiedApp("owner", createBridge(),);

    const requested = await post(app, "/api/auth/email/change/request", { newEmail: "New@Example.com", },);
    expect(requested.status,).toBe(200,);
    expect(await requested.json(),).toEqual(expect.objectContaining({ ok: true, },),);

    // Delivered to the NEW (normalized) address; old email untouched.
    expect(messages,).toHaveLength(1,);
    expect(messages[0]?.to,).toBe("new@example.com",);
    expect((await readUser("owner",))?.email,).toBe("old@example.com",);
    expect((await readUser("owner",))?.email_verified_at,).toBeNull();

    const token = messages[0]?.body.match(/\b[a-f0-9]{64}\b/,)?.[0] ?? "";
    expect(token,).toHaveLength(64,);

    const confirmed = await post(app, "/api/auth/email/change/confirm", { token, },);
    expect(confirmed.status,).toBe(200,);
    expect(await confirmed.json(),).toEqual(expect.objectContaining({ ok: true, },),);

    const user = await readUser("owner",);
    expect(user?.email,).toBe("new@example.com",);
    expect(user?.email_verified_at,).not.toBeNull();

    // Single-use: the same token cannot confirm twice.
    const replay = await post(app, "/api/auth/email/change/confirm", { token, },);
    expect(replay.status,).toBe(400,);
  });

  test("duplicate newEmail held by another user answers 409 and issues nothing", async () => {
    await seedUser("owner", "old@example.com",);
    await seedUser("someone-else", "taken@example.com",);
    const app = identifiedApp("owner", createBridge(),);

    const res = await post(app, "/api/auth/email/change/request", { newEmail: "taken@example.com", },);
    expect(res.status,).toBe(409,);
    expect(messages,).toHaveLength(0,);
    expect((await readUser("owner",))?.email,).toBe("old@example.com",);
  });

  test("foreign token is rejected uniformly and not consumed", async () => {
    await seedUser("owner", "old@example.com",);
    await seedUser("someone-else", "other-old@example.com",);
    const bridge = createBridge();
    const ownerApp = identifiedApp("owner", bridge,);
    const otherApp = identifiedApp("someone-else", bridge,);

    await post(ownerApp, "/api/auth/email/change/request", { newEmail: "owner-new@example.com", },);
    const token = messages[0]?.body.match(/\b[a-f0-9]{64}\b/,)?.[0] ?? "";

    // Another session user cannot spend the owner's token.
    const foreign = await post(otherApp, "/api/auth/email/change/confirm", { token, },);
    expect(foreign.status,).toBe(400,);
    expect((await readUser("owner",))?.email,).toBe("old@example.com",);
    expect((await readUser("someone-else",))?.email,).toBe("other-old@example.com",);

    // The rightful owner can still confirm afterwards.
    const own = await post(ownerApp, "/api/auth/email/change/confirm", { token, },);
    expect(own.status,).toBe(200,);
    expect((await readUser("owner",))?.email,).toBe("owner-new@example.com",);
  });

  test("unknown token answers uniform 400", async () => {
    await seedUser("owner", "old@example.com",);
    const app = identifiedApp("owner", createBridge(),);

    const res = await post(app, "/api/auth/email/change/confirm", { token: "a".repeat(64,), },);
    expect(res.status,).toBe(400,);
    expect((await readUser("owner",))?.email,).toBe("old@example.com",);
  });

  test("unauthenticated request and confirm answer 401", async () => {
    await seedUser("owner", "old@example.com",);
    const app = anonymousApp(createBridge(),);

    const requested = await post(app, "/api/auth/email/change/request", { newEmail: "new@example.com", },);
    expect(requested.status,).toBe(401,);

    const confirmed = await post(app, "/api/auth/email/change/confirm", { token: "a".repeat(64,), },);
    expect(confirmed.status,).toBe(401,);
    expect(messages,).toHaveLength(0,);
  });

  test("invalid newEmail answers 400 and delivers nothing", async () => {
    await seedUser("owner", "old@example.com",);
    const app = identifiedApp("owner", createBridge(),);

    const res = await post(app, "/api/auth/email/change/request", { newEmail: "not-an-email", },);
    expect(res.status,).toBe(400,);
    expect(messages,).toHaveLength(0,);
  });
});

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Tests for admin users routes (list/get/update role/delete).
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { Db, } from "../../db";
import type { DB, } from "../../db/schema";
import { REDACTED_MARKER, } from "../../integrations/secrets";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { usersRoutes, wouldRemoveLastAdmin, } from "./users";

/**
 * Minimal DB stub: the first query reads the target role, the second reads the
 * remaining-admin count aggregate.
 * @param countValue - value the count aggregate returns
 * @returns a Kysely-shaped stub
 */
function stubCountDb(countValue: unknown,): Kysely<DB> {
  let calls = 0;
  const chain = (result: unknown,) => ({
    select: () => chain(result,),
    where: () => chain(result,),
    executeTakeFirst: async () => result,
  });

  const db = {
    fn: { count: () => ({ as: () => "count", }), },
    selectFrom: () => {
      calls++;
      return chain(calls === 1 ? { role: "admin", status: "active", } : { count: countValue, },);
    },
  };

  return db as unknown as Kysely<DB>;
}

/**
 * @param db
 * @param userRole
 */
function makeApp(db: Kysely<DB>, userRole: string | null,) {
  const app = new Elysia({ name: "test-users", },);
  app.derive((): { userId: string | null; userRole: string | null } => ({
    userId: userRole ? `test-user-${userRole}` : null,
    userRole,
  }));

  return app.use(usersRoutes({ database: db, config: {} as Config, }, "/api",),);
}

let db: Kysely<DB>;
let sqlite: TestDb["sqlite"];
const TEST_USER = "00000000-0000-0000-0000-000000000040";
const OTHER_USER = "00000000-0000-0000-0000-000000000041";

beforeAll(async () => {
  const tdb = await createTestDb();
  db = tdb.db;
  sqlite = tdb.sqlite;
  await insertUsers(db, "alice", "Alice", { id: TEST_USER, },);
  await insertUsers(db, "bob", "Bob", { id: OTHER_USER, role: "user", },);
},);

afterAll(() => {
  sqlite.close();
},);

describe("admin users routes", () => {
  test("GET /api/admin/users returns 401 for anonymous", async () => {
    const app = makeApp(db, null,);
    const res = await app.handle(new Request("http://localhost/api/admin/users",),);
    expect(res.status,).toBe(401,);
  });

  test("GET /api/admin/users returns 403 for non-admin", async () => {
    const app = makeApp(db, "user",);
    const res = await app.handle(new Request("http://localhost/api/admin/users",),);
    expect(res.status,).toBe(403,);
  });

  test("GET /api/admin/users returns 200 for admin", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(new Request("http://localhost/api/admin/users",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { data: unknown[]; total: number };
    expect(Array.isArray(body.data,),).toBe(true,);
    expect(body.total,).toBeGreaterThanOrEqual(2,);
  });

  test("GET /api/admin/users?q=ali applies search filter", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(new Request("http://localhost/api/admin/users?q=ali",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { data: { username: string }[] };
    expect(body.data.some((u,) => u.username === "alice"),).toBe(true,);
  });

  test("GET /api/admin/users?role=user filters by role", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(new Request("http://localhost/api/admin/users?role=user",),);
    expect(res.status,).toBe(200,);
  });

  test("GET /api/admin/users/:id returns 200 for admin (existing user)", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(new Request(`http://localhost/api/admin/users/${TEST_USER}`,),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { id: string; username: string };
    expect(body.username,).toBe("alice",);
  });

  test("GET /api/admin/users/:id returns 404 for bogus id", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request("http://localhost/api/admin/users/00000000-0000-0000-0000-000000000999",),
    );

    expect(res.status,).toBe(404,);
  });

  test("GET /api/admin/users/:id returns 403 for non-admin", async () => {
    const app = makeApp(db, "user",);
    const res = await app.handle(new Request(`http://localhost/api/admin/users/${TEST_USER}`,),);
    expect(res.status,).toBe(403,);
  });

  test("PATCH /api/admin/users/:id/role returns 200 for valid role update", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request(`http://localhost/api/admin/users/${TEST_USER}/role`, {
        method: "PATCH",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ role: "viewer", },),
      },),
    );

    expect(res.status,).toBe(200,);
  });

  test("PATCH /api/admin/users/:id/role returns 400 for invalid role", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request(`http://localhost/api/admin/users/${TEST_USER}/role`, {
        method: "PATCH",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ role: "not-a-real-role", },),
      },),
    );

    // Runtime enum check (schema is a plain string — see AdminRoleUpdateBody):
    // out-of-enum values are a 400, never a silent write.
    expect(res.status,).toBe(400,);
  });

  test("DELETE /api/admin/users/:id returns 204 for admin", async () => {
    const app = makeApp(db, "admin",);
    const res = await app.handle(
      new Request(`http://localhost/api/admin/users/${OTHER_USER}`, { method: "DELETE", },),
    );

    expect(res.status,).toBe(204,);
  });

  test("DELETE /api/admin/users/:id returns 403 for non-admin", async () => {
    const app = makeApp(db, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/admin/users/${TEST_USER}`, { method: "DELETE", },),
    );

    expect(res.status,).toBe(403,);
  });

  test("PATCH role refuses to demote the last admin", async () => {
    const tdb = await createTestDb();
    try {
      const target = await insertUsers(tdb.db, "only-admin", "Only Admin", { role: "admin", status: "active", },);
      const res = await makeApp(tdb.db, "admin",).handle(
        new Request(`http://localhost/api/admin/users/${target}/role`, {
          method: "PATCH",
          headers: { "content-type": "application/json", },
          body: JSON.stringify({ role: "user", },),
        },),
      );

      expect(res.status,).toBe(400,);
      const row = await tdb.db.selectFrom("users",).select("role",).where("id", "=", target,).executeTakeFirst();
      expect(row?.role,).toBe("admin",);
    } finally {
      tdb.sqlite.close();
    }
  });

  test("GET /api/admin/users/:id redacts a BYO apiKey from settings", async () => {
    // Own DB per test: the suite's beforeAll rows are shared by older tests.
    const tdb = await createTestDb();
    try {
      const target = await insertUsers(tdb.db, "byo-user", "BYO", {
        settings: JSON.stringify({
          provider: "openai",
          apiKey: "sk-plain-secret",
          theme: "dark",
        },),
      },);

      const res = await makeApp(tdb.db, "admin",).handle(
        new Request(`http://localhost/api/admin/users/${target}`,),
      );

      expect(res.status,).toBe(200,);

      const raw = await res.text();
      expect(raw,).not.toContain("sk-plain-secret",);
      const body = JSON.parse(raw,) as { settings: string | Record<string, unknown> };
      const settings = typeof body.settings === "string"
        ? JSON.parse(body.settings,) as Record<string, unknown>
        : body.settings;

      expect(settings.apiKey,).toBe(REDACTED_MARKER,);
      expect(settings.provider,).toBe("openai",);
      expect(settings.theme,).toBe("dark",);
    } finally {
      tdb.sqlite.close();
    }
  });
});

describe("wouldRemoveLastAdmin count parsing", () => {
  test("refuses the demotion when the remaining-admin count is unparseable", async () => {
    expect(await wouldRemoveLastAdmin(stubCountDb("not-a-number",), "target",),).toBe(true,);
    expect(await wouldRemoveLastAdmin(stubCountDb(Number.NaN,), "target",),).toBe(true,);
  });

  test("allows the demotion when other admins remain", async () => {
    expect(await wouldRemoveLastAdmin(stubCountDb(2,), "target",),).toBe(false,);
    expect(await wouldRemoveLastAdmin(stubCountDb("3",), "target",),).toBe(false,);
  });

  test("refuses the demotion when no other admin remains", async () => {
    expect(await wouldRemoveLastAdmin(stubCountDb(0,), "target",),).toBe(true,);
  });
});

describe("admin users last-admin guard atomicity", () => {
  test("two concurrent demotions of the last two admins keep one admin", async () => {
    const tdb = await createTestDb();
    try {
      const adminA = await insertUsers(tdb.db, "admin-a", "Admin A", { role: "admin", status: "active", },);
      const adminB = await insertUsers(tdb.db, "admin-b", "Admin B", { role: "admin", status: "active", },);
      const app = makeApp(tdb.db, "admin",);

      const demote = (id: string,) =>
        app.handle(
          new Request(`http://localhost/api/admin/users/${id}/role`, {
            method: "PATCH",
            headers: { "content-type": "application/json", },
            body: JSON.stringify({ role: "user", },),
          },),
        );

      const [first, second,] = await Promise.all([demote(adminA,), demote(adminB,),],);

      expect([first.status, second.status,].sort(),).toEqual([200, 400,],);
      const admins = await tdb.db.selectFrom("users",).select("id",).where("role", "=", "admin",).execute();
      expect(admins.length,).toBe(1,);
    } finally {
      tdb.sqlite.close();
    }
  });

  test("two concurrent deletes of the last two admins remove exactly one", async () => {
    const tdb = await createTestDb();
    try {
      const adminA = await insertUsers(tdb.db, "admin-a", "Admin A", { role: "admin", status: "active", },);
      const adminB = await insertUsers(tdb.db, "admin-b", "Admin B", { role: "admin", status: "active", },);
      const app = makeApp(tdb.db, "admin",);

      const remove = (id: string,) =>
        app.handle(new Request(`http://localhost/api/admin/users/${id}`, { method: "DELETE", },),);

      const [first, second,] = await Promise.all([remove(adminA,), remove(adminB,),],);

      expect([first.status, second.status,].sort(),).toEqual([204, 400,],);
      const remaining = await tdb.db.selectFrom("users",).select("id",).select("role",).execute();
      expect(remaining.length,).toBe(1,);
      expect(remaining[0]?.role,).toBe("admin",);
    } finally {
      tdb.sqlite.close();
    }
  });
});

describe("admin users last-admin guard count parsing", () => {
  /**
   * @param count - the aggregate count the stubbed query reports
   * @returns a database stub whose remaining-admin aggregate is `count`
   */
  function stubAdminCountDb(count: unknown,): Db {
    let call = 0;
    const builder = (result: unknown,) => {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.where = () => chain;
      chain.executeTakeFirst = async () => result;
      return chain;
    };

    return {
      fn: { count: () => ({ as: () => ({ count: true, }), }), },
      selectFrom: () => {
        call += 1;
        return builder(call === 1 ? { role: "admin", status: "active", } : { count, },);
      },
    } as unknown as Db;
  }

  test("refuses the demotion when the remaining-admin count is not numeric", async () => {
    expect(await wouldRemoveLastAdmin(stubAdminCountDb("not-a-number",), "target",),).toBe(true,);
    expect(await wouldRemoveLastAdmin(stubAdminCountDb(Number.NaN,), "target",),).toBe(true,);
  });
});

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the admin global generation pause control.
 *
 * Covers auth gates, body validation, the persisted system_config value and
 * the operator audit row.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { getConfigValue, } from "../../admin/config";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, resetTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { generationPauseRoutes, } from "./generation-pause";

/** Compose the pause routes behind a role-derived auth context. */
function makeApp(db: Kysely<DB>, userRole: string | null,): Elysia {
  const app = new Elysia({ name: "test-generation-pause", },);
  app.derive((): { userId: string | null; userRole: string | null } => ({
    userId: userRole ? `test-user-${userRole}` : null,
    userRole,
  }));

  return app.use(generationPauseRoutes({ database: db, config: {} as Config, }, "/api",),);
}

/** PUT a pause body through the given app. */
function putPause(app: Elysia, body: unknown,) {
  return app.handle(
    new Request("http://localhost/api/admin/generation/pause", {
      method: "PUT",
      headers: { "content-type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

let db: Kysely<DB>;
let sqlite: TestDb["sqlite"];

beforeAll(async () => {
  const created = await createTestDb();
  db = created.db;
  sqlite = created.sqlite;
},);

beforeEach(() => {
  resetTestDb(sqlite,);
},);

afterAll(async () => {
  await db.destroy();
},);

describe("admin generation pause routes", () => {
  test("GET returns 401 for anonymous", async () => {
    const res = await makeApp(db, null,).handle(
      new Request("http://localhost/api/admin/generation/pause",),
    );

    expect(res.status,).toBe(401,);
  });

  test("GET returns 403 for non-admin", async () => {
    const res = await makeApp(db, "user",).handle(
      new Request("http://localhost/api/admin/generation/pause",),
    );

    expect(res.status,).toBe(403,);
  });

  test("GET reports the initial unpaused state", async () => {
    const res = await makeApp(db, "admin",).handle(
      new Request("http://localhost/api/admin/generation/pause",),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { paused: boolean; key: string; updatedAt: string | null };
    expect(body.paused,).toBe(false,);
    expect(body.key,).toBe("generation_paused",);
    expect(body.updatedAt,).toBeNull();
  });

  test("PUT returns 403 for non-admin", async () => {
    const res = await putPause(makeApp(db, "user",), { paused: true, },);
    expect(res.status,).toBe(403,);
  });

  test("PUT rejects a body without a boolean paused", async () => {
    const res = await putPause(makeApp(db, "admin",), {},);
    expect(res.status,).toBe(422,);
  });

  test("PUT pauses, persists the key and writes the audit row", async () => {
    const app = makeApp(db, "admin",);
    const res = await putPause(app, { paused: true, reason: "maintenance", },);
    expect(res.status,).toBe(200,);

    const body = await res.json() as { paused: boolean; key: string; updatedAt: string | null };
    expect(body.paused,).toBe(true,);
    expect(body.key,).toBe("generation_paused",);
    expect(typeof body.updatedAt,).toBe("string",);
    expect(await getConfigValue(db, "generation_paused",),).toBe("true",);

    const audit = await db.selectFrom("log_entries",)
      .select(["action", "module", "message",],)
      .where("action", "=", "generation.pause",)
      .executeTakeFirst();

    expect(audit?.module,).toBe("admin-generation-pause",);
    expect(audit?.message,).toContain("maintenance",);

    const readBack = await app.handle(
      new Request("http://localhost/api/admin/generation/pause",),
    );

    expect((await readBack.json() as { paused: boolean }).paused,).toBe(true,);
  });

  test("PUT resumes and persists false", async () => {
    const app = makeApp(db, "admin",);
    expect((await putPause(app, { paused: true, },)).status,).toBe(200,);
    const res = await putPause(app, { paused: false, },);
    expect(res.status,).toBe(200,);
    expect(await getConfigValue(db, "generation_paused",),).toBe("false",);
  });
});

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin SD template routes: CRUD over the `sd.templates` system_config blob.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { sdTemplatesRoutes, } from "./sd-templates";

/** Strip the flat `meta` envelope jsonResponse appends. */
function dataOf(body: Record<string, unknown>,): Record<string, unknown> {
  const { meta, ...data } = body;
  void meta;
  return data;
}

function makeApp(db: Kysely<DB>, userRole: string, config: Config,) {
  const app = new Elysia({ name: `test-sd-templates-${userRole}`, },);
  app.derive(() => ({ userId: `test-user-${userRole}`, userRole, }));
  return app.use(sdTemplatesRoutes({ database: db, config, },),);
}

const mockConfig = {} as unknown as Config;

describe("admin sd-templates routes", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "admin-user", "Admin", { id: "admin-user" as never, },);
    await insertUsers(db, "plain-user", "Plain", { id: "plain-user" as never, },);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("403 for a caller without admin.settings", async () => {
    const app = makeApp(db, "user", mockConfig,);
    const res = await app.handle(new Request("http://localhost/api/admin/sd-templates",),);
    expect(res.status,).toBe(403,);
  });

  test("GET starts empty and round-trips create → update → delete", async () => {
    const app = makeApp(db, "admin", mockConfig,);

    const empty = await app.handle(new Request("http://localhost/api/admin/sd-templates",),);
    expect(empty.status,).toBe(200,);
    expect(dataOf(await empty.json() as Record<string, unknown>,),).toEqual({},);

    const created = await app.handle(
      new Request("http://localhost/api/admin/sd-templates", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ id: "tmpl-1", name: "Portrait", content: "a portrait prompt", },),
      },),
    );

    expect(created.status,).toBe(200,);
    expect(dataOf(await created.json() as Record<string, unknown>,),).toEqual({
      id: "tmpl-1",
      name: "Portrait",
      content: "a portrait prompt",
    },);

    const dup = await app.handle(
      new Request("http://localhost/api/admin/sd-templates", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ id: "tmpl-1", name: "Again", content: "x", },),
      },),
    );

    expect(dup.status,).toBe(400,);

    const updated = await app.handle(
      new Request("http://localhost/api/admin/sd-templates/tmpl-1", {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ name: "Portrait v2", },),
      },),
    );

    expect(updated.status,).toBe(200,);
    const updatedBody = dataOf(await updated.json() as Record<string, unknown>,) as {
      id: string;
      name: string;
      content: string;
    };

    expect(updatedBody.name,).toBe("Portrait v2",);
    expect(updatedBody.content,).toBe("a portrait prompt",);

    const missingPut = await app.handle(
      new Request("http://localhost/api/admin/sd-templates/no-such", {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ name: "x", },),
      },),
    );

    expect(missingPut.status,).toBe(404,);

    const list = await app.handle(new Request("http://localhost/api/admin/sd-templates",),);
    const profiles = dataOf(await list.json() as Record<string, unknown>,);
    expect(profiles["tmpl-1"],).toBeDefined();

    const removed = await app.handle(
      new Request("http://localhost/api/admin/sd-templates/tmpl-1", { method: "DELETE", },),
    );

    expect(removed.status,).toBe(204,);

    const missingDelete = await app.handle(
      new Request("http://localhost/api/admin/sd-templates/tmpl-1", { method: "DELETE", },),
    );

    expect(missingDelete.status,).toBe(404,);
  });
});

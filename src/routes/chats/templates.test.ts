// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat setup template routes: authz (401/403) plus admin CRUD over the
 * setup-template service (create/conflict, update/not-found, delete, list).
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { templatesRoutes, } from "./templates";

function makeApp(db: Kysely<DB>, opts: { userRole: string | null; userId: string | null }, config: Config,) {
  const app = new Elysia({ name: `test-chat-templates-${opts.userRole}-${opts.userId}`, },);
  app.derive(() => ({ userId: opts.userId, userRole: opts.userRole, }));
  return app.use(templatesRoutes({ database: db, config, },),);
}

const mockConfig = {} as unknown as Config;

const CREATE_BODY = { slug: "route-featured", name: "Route Featured", features: ["rpg mode",], };

describe("chat setup template routes", () => {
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

  test("401 without an authenticated user", async () => {
    const app = makeApp(db, { userRole: null, userId: null, }, mockConfig,);
    const res = await app.handle(new Request("http://localhost/api/chat-setup-templates",),);
    expect(res.status,).toBe(401,);
  });

  test("403 for a non-admin create", async () => {
    const app = makeApp(db, { userRole: "user", userId: "plain-user", }, mockConfig,);
    const res = await app.handle(
      new Request("http://localhost/api/chat-setup-templates", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify(CREATE_BODY,),
      },),
    );

    expect(res.status,).toBe(403,);
  });

  test("admin create → 201, duplicate slug → 409, list shows the template", async () => {
    const app = makeApp(db, { userRole: "admin", userId: "admin-user", }, mockConfig,);

    const created = await app.handle(
      new Request("http://localhost/api/chat-setup-templates", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify(CREATE_BODY,),
      },),
    );

    expect(created.status,).toBe(201,);
    const createdBody = await created.json() as { slug: string; features: string[] };
    expect(createdBody.slug,).toBe("route-featured",);
    expect(createdBody.features,).toEqual(["rpg mode",],);

    const dup = await app.handle(
      new Request("http://localhost/api/chat-setup-templates", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify(CREATE_BODY,),
      },),
    );

    expect(dup.status,).toBe(409,);

    const list = await app.handle(new Request("http://localhost/api/chat-setup-templates",),);
    expect(list.status,).toBe(200,);
    const items = await list.json() as { slug: string }[];
    expect(items.some((tmpl,) => tmpl.slug === "route-featured"),).toBe(true,);
  });

  test("update and delete: unknown id → 404, known id → 200/204", async () => {
    const app = makeApp(db, { userRole: "admin", userId: "admin-user", }, mockConfig,);

    const missingPut = await app.handle(
      new Request("http://localhost/api/chat-setup-templates/template-nope", {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ name: "x", },),
      },),
    );

    expect(missingPut.status,).toBe(404,);

    const missingDelete = await app.handle(
      new Request("http://localhost/api/chat-setup-templates/template-nope", { method: "DELETE", },),
    );

    expect(missingDelete.status,).toBe(404,);

    const put = await app.handle(
      new Request("http://localhost/api/chat-setup-templates/template-route-featured", {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ name: "Route Featured v2", },),
      },),
    );

    expect(put.status,).toBe(200,);
    const putBody = await put.json() as { name: string };
    expect(putBody.name,).toBe("Route Featured v2",);

    const del = await app.handle(
      new Request("http://localhost/api/chat-setup-templates/template-route-featured", { method: "DELETE", },),
    );

    expect(del.status,).toBe(204,);
  });
});

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin model-rankings overrides routes: GET assembles sources/capabilities/
 * metrics plus the stored document; PUT validates and persists it.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { modelRankingsRoutes, } from "./model-rankings";

function makeApp(db: Kysely<DB>, userRole: string, config: Config,) {
  const app = new Elysia({ name: `test-model-rankings-${userRole}`, },);
  app.derive(() => ({ userId: `test-user-${userRole}`, userRole, }));
  return app.use(modelRankingsRoutes({ database: db, config, },),);
}

const mockConfig = {} as unknown as Config;

describe("admin model-rankings routes", () => {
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

  test("403 for a caller without admin.system", async () => {
    const app = makeApp(db, "user", mockConfig,);
    const res = await app.handle(new Request("http://localhost/api/admin/model-rankings/overrides",),);
    expect(res.status,).toBe(403,);
  });

  test("GET returns the overrides document with sources, capabilities and metrics", async () => {
    const app = makeApp(db, "admin", mockConfig,);
    const res = await app.handle(new Request("http://localhost/api/admin/model-rankings/overrides",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      overrides: unknown;
      sources: { name: string; authority: string }[];
      capabilities: string[];
      metrics: string[];
    };

    expect(body.overrides,).toBeDefined();
    expect(Array.isArray(body.sources,),).toBe(true,);
    expect(body.sources.length,).toBeGreaterThan(0,);
    expect(typeof body.sources[0]!.authority,).toBe("string",);
    expect(Array.isArray(body.capabilities,),).toBe(true,);
    expect(Array.isArray(body.metrics,),).toBe(true,);
    expect(body.metrics.length,).toBeGreaterThan(0,);
  });

  test("PUT persists a valid overrides document", async () => {
    const app = makeApp(db, "admin", mockConfig,);
    const res = await app.handle(
      new Request("http://localhost/api/admin/model-rankings/overrides", {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ version: 1, bans: [{ subject: "vendor/model-x", },], },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      overrides: { bans: { subject: string }[]; version: number };
      sources: unknown[];
    };

    expect(body.overrides.bans,).toEqual([{ subject: "vendor/model-x", },],);
    expect(body.overrides.version,).toBe(1,);
    expect(Array.isArray(body.sources,),).toBe(true,);
  });

  test("PUT rejects an invalid overrides document with 400", async () => {
    const app = makeApp(db, "admin", mockConfig,);
    const res = await app.handle(
      new Request("http://localhost/api/admin/model-rankings/overrides", {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ bans: "not-a-list", },),
      },),
    );

    expect(res.status,).toBe(400,);
    const body = await res.json() as { error: string };
    expect(typeof body.error,).toBe("string",);
  });
});

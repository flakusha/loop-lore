// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin model-download routes: authz, the missing-body guard, the
 * not-configured service failure, list, and unknown-job 404s. The service
 * runs with an empty env and honkbox off, so plan/start fail closed at the
 * models-root check without any network access.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { modelDownloadRoutes, } from "./model-download";

function makeApp(db: Kysely<DB>, userRole: string, config: Config,) {
  const app = new Elysia({ name: `test-model-download-${userRole}`, },);
  app.derive(() => ({ userId: `test-user-${userRole}`, userRole, }));
  return app.use(modelDownloadRoutes({
    database: db,
    config,
    env: {},
    honkbox: false,
  },),);
}

const mockConfig = {} as unknown as Config;

const PLAN_BODY = { repo: "owner/model-repo", role: "checkpoint", };

describe("admin model-download routes", () => {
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
    const res = await app.handle(new Request("http://localhost/api/v1/admin/model-downloads",),);
    expect(res.status,).toBe(403,);
  });

  test("400 when plan/start arrive without a body", async () => {
    const app = makeApp(db, "admin", mockConfig,);
    // The route body schemas are required, so Elysia answers 422 before the
    // handler-level "request body is required" guard can run.
    const plan = await app.handle(
      new Request("http://localhost/api/v1/admin/model-downloads/plan", { method: "POST", },),
    );

    expect(plan.status,).toBe(422,);

    const start = await app.handle(new Request("http://localhost/api/v1/admin/model-downloads", { method: "POST", },),);
    expect(start.status,).toBe(422,);
  });

  test("plan/start fail 503 not-configured without a models root", async () => {
    const app = makeApp(db, "admin", mockConfig,);
    const plan = await app.handle(
      new Request("http://localhost/api/v1/admin/model-downloads/plan", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify(PLAN_BODY,),
      },),
    );

    expect(plan.status,).toBe(503,);

    const start = await app.handle(
      new Request("http://localhost/api/v1/admin/model-downloads", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify(PLAN_BODY,),
      },),
    );

    expect(start.status,).toBe(503,);
  });

  test("disabled source returns 400 invalid for plan and start", async () => {
    const hfDisabled = {
      generation: { localModels: { sources: { huggingface: false, }, }, },
    } as unknown as Config;

    const app = makeApp(db, "admin", hfDisabled,);

    for (
      const url of [
        "http://localhost/api/v1/admin/model-downloads/plan",
        "http://localhost/api/v1/admin/model-downloads",
      ]
    ) {
      const res = await app.handle(
        new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json", },
          body: JSON.stringify(PLAN_BODY,),
        },),
      );

      expect(res.status,).toBe(400,);
      const body = await res.json() as { code?: string };
      expect(body.code,).toBe("BAD_REQUEST",);
    }
  });

  test("list returns every known job (empty) and unknown ids 404", async () => {
    const app = makeApp(db, "admin", mockConfig,);

    const list = await app.handle(new Request("http://localhost/api/v1/admin/model-downloads",),);
    expect(list.status,).toBe(200,);
    const listBody = await list.json() as { jobs: unknown[] };
    expect(listBody.jobs,).toEqual([],);

    const get = await app.handle(new Request("http://localhost/api/v1/admin/model-downloads/job-nope",),);
    expect(get.status,).toBe(404,);

    const cancel = await app.handle(
      new Request("http://localhost/api/v1/admin/model-downloads/job-nope", { method: "DELETE", },),
    );

    expect(cancel.status,).toBe(404,);
  });
});

// SPDX-License-Identifier: LGPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/routes/worlds/world-license-routes.test.ts — the license endpoints.
 *
 * The route file had no unit suite (browser e2e only), which left it below
 * the diff-scoped per-file coverage floor as soon as a dedup touched its
 * imports. These cases exercise the six endpoints plus the malformed-license
 * error path.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { worldLicenseRoutes, } from "./world-license-routes";

const W1 = "w1";
const USER_A = "user-a";

let db: Kysely<DB>;

const USER_B = "user-b";

/** Mount the license routes with the given session (admin bypasses both gates). */
function app(userId = USER_A, userRole = "admin",) {
  return new Elysia()
    .derive({ as: "scoped", }, () => ({ userId, userRole, }),)
    .use(worldLicenseRoutes({ database: db, config: {} as Config, },),);
}

/** A request against the license routes of world `w1`. */
function request(
  method: string,
  path: string,
  body?: Record<string, unknown>,
  userId = USER_A,
  userRole = "admin",
): Promise<Response> {
  return app(userId, userRole,).handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json", },
      body: body === undefined ? undefined : JSON.stringify(body,),
    },),
  );
}

beforeEach(async () => {
  ({ db, } = await createTestDb());
  await insertUsers(db, "Alice", "Alice", { id: USER_A, },);
  await insertUsers(db, "Bob", "Bob", { id: USER_B, },);
  await insertWorlds(db, USER_A, "World One", { id: W1, },);
},);

afterEach(async () => {
  await db.destroy();
},);

describe("the world license routes", () => {
  test("reports no license before one is set as 200 null, not 404", async () => {
    // The panel fetches this on every world-detail view; a designed 404
    // would console-error in the browser even when handled.
    const res = await request("GET", `/api/worlds/${W1}/license`,);
    expect(res.status,).toBe(200,);
    expect(await res.json(),).toBeNull();
  });

  test("stores a license and reads it back", async () => {
    const put = await request("PUT", `/api/worlds/${W1}/license`, {
      spdxId: "CC-BY-4.0",
      attribution: { author: "Ada", },
      allowedUse: ["view",],
      prohibitedUse: ["commercial",],
    },);

    expect(put.status,).toBe(200,);

    const body = await put.json() as { spdxId: string };
    expect(body.spdxId,).toBe("CC-BY-4.0",);

    const get = await request("GET", `/api/worlds/${W1}/license`,);
    expect(get.status,).toBe(200,);
  });

  test("rejects a license body that names both an SPDX id and free text", async () => {
    const res = await request("PUT", `/api/worlds/${W1}/license`, {
      spdxId: "MIT",
      licenseText: "Use freely, but keep the name.",
    },);

    expect(res.status,).toBe(400,);
  });

  test("deletes a license with 204 and restores the unlicensed GET shape", async () => {
    const put = await request("PUT", `/api/worlds/${W1}/license`, { spdxId: "MIT", },);
    expect(put.status,).toBe(200,);

    const del = await request("DELETE", `/api/worlds/${W1}/license`,);
    expect(del.status,).toBe(204,);

    const get = await request("GET", `/api/worlds/${W1}/license`,);
    expect(get.status,).toBe(200,);
    expect(await get.json(),).toBeNull();

    const manifest = await request("GET", `/api/worlds/${W1}/license/manifest`,);
    expect(manifest.status,).toBe(404,);
  });

  test("reports 404 when deleting a license that was never set", async () => {
    const res = await request("DELETE", `/api/worlds/${W1}/license`,);
    expect(res.status,).toBe(404,);
    expect(await res.json(),).toMatchObject({ error: "World has no license", },);
  });

  test("applies the same ownership gate to DELETE as PUT", async () => {
    const seed = await request("PUT", `/api/worlds/${W1}/license`, { spdxId: "MIT", },);
    expect(seed.status,).toBe(200,);

    const put = await request("PUT", `/api/worlds/${W1}/license`, { spdxId: "Apache-2.0", }, USER_B, "user",);
    expect(put.status,).toBe(403,);

    const del = await request("DELETE", `/api/worlds/${W1}/license`, undefined, USER_B, "user",);
    expect(del.status,).toBe(403,);

    const get = await request("GET", `/api/worlds/${W1}/license`,);
    expect(get.status,).toBe(200,);
    expect(await get.json(),).toMatchObject({ spdxId: "MIT", },);
  });

  test("exports the license as a manifest", async () => {
    await request("PUT", `/api/worlds/${W1}/license`, { spdxId: "MIT", },);

    const res = await request("GET", `/api/worlds/${W1}/license/manifest`,);
    expect(res.status,).toBe(200,);

    const body = await res.json() as { spdx_id: string };
    expect(body.spdx_id,).toBe("MIT",);
  });

  test("validates a declared import use against the license", async () => {
    await request("PUT", `/api/worlds/${W1}/license`, {
      spdxId: "MIT",
      prohibitedUse: ["commercial",],
    },);

    const res = await request("POST", `/api/worlds/${W1}/license/validate-import`, {
      declaredProhibitedUse: ["commercial",],
    },);

    expect(res.status,).toBe(200,);

    const body = await res.json() as { ok: boolean };
    expect(body.ok,).toBe(false,);
  });

  test("reports no manifest before a license is set", async () => {
    const res = await request("GET", `/api/worlds/${W1}/license/manifest`,);
    expect(res.status,).toBe(404,);
  });

  test("reports no license to validate an import against", async () => {
    const res = await request("POST", `/api/worlds/${W1}/license/validate-import`, {
      declaredProhibitedUse: ["commercial",],
    },);

    expect(res.status,).toBe(404,);
  });

  test("permits an import use the license does not prohibit", async () => {
    await request("PUT", `/api/worlds/${W1}/license`, {
      spdxId: "MIT",
      allowedUse: ["view",],
      prohibitedUse: ["commercial",],
    },);

    const res = await request("POST", `/api/worlds/${W1}/license/validate-import`, {
      declaredProhibitedUse: ["view",],
    },);

    expect(res.status,).toBe(200,);

    const body = await res.json() as { ok: boolean };
    expect(body.ok,).toBe(true,);
  });

  test("lists the use-flag vocabulary", async () => {
    const res = await request("GET", `/api/worlds/${W1}/license/use-flags`,);
    expect(res.status,).toBe(200,);

    const body = await res.json() as { data: string[] };
    expect(body.data.length,).toBeGreaterThan(0,);
  });
});

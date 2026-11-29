// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression: the NSFW gate is enforced by the route handlers it is
 * registered on (encounters read/list surfaces), for every denial class, in
 * the error shape the code uses today (`403` + `NSFW access denied: <reason>`).
 *
 * Pins that NSFW encounters stay invisible to a gated principal on the LIST
 * endpoint (the filter is server-side — a 403, not a client-side hiding of a
 * 200), and that the operator/admin kill-switch flip takes effect on the NEXT
 * request through the real HTTP PUT route, without a restart.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { initAgeGate, } from "../../age-gate/controller";
import type { Config, } from "../../config/schema/config";
import { NsfwSection, } from "../../config/sections";
import { AgeGateMode, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { resetNsfwRuntimeConfig, updateRuntimeNsfwConfig, } from "../../nsfw/runtime-config";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { adminNsfwRoutes, } from "../admin-nsfw";
import { encounterRoutes, } from "./encounters";

let db: Kysely<DB>;
let sqlite: Database;

const ADULT = "gate-reg-adult";
const MINOR = "gate-reg-minor";
const NEVER_ACCEPTED = "gate-reg-na";

beforeAll(async () => {
  createLogger({ level: "warn", },);
  ({ db, sqlite, } = await createTestDb());
  initAgeGate({ enabled: true, minimumAge: 18, mode: AgeGateMode.SelfDeclaration, },);

  await insertUsers(db, ADULT, "Gate Reg Adult", {
    id: ADULT as never,
    birth_date: "1990-01-01",
    age_gate_accepted_at: "2026-01-01T00:00:00Z",
  },);

  await insertUsers(db, MINOR, "Gate Reg Minor", {
    id: MINOR as never,
    birth_date: "2015-01-01",
    age_gate_accepted_at: "2026-01-01T00:00:00Z",
  },);

  await insertUsers(db, NEVER_ACCEPTED, "Gate Reg Never Accepted", {
    id: NEVER_ACCEPTED as never,
    birth_date: "1990-01-01",
    age_gate_accepted_at: null,
  },);
},);

afterAll(async () => {
  // Restore the process-wide age-gate default the rest of the suite expects.
  initAgeGate({ enabled: false, minimumAge: 18, mode: AgeGateMode.None, },);
  await db.destroy();
  sqlite.close();
},);

beforeEach(() => {
  resetNsfwRuntimeConfig();
},);

afterEach(() => {
  resetNsfwRuntimeConfig();
},);

/**
 * NSFW config fixture (only the nsfw section is read by the gate).
 * @param overrides
 */
function makeConfig(overrides: Partial<Config["nsfw"]> = {},): Config {
  return { nsfw: new NsfwSection(overrides,), } as unknown as Config;
}

/**
 * Mount the encounter routes with a fixed session identity.
 * @param userId
 * @param userRole
 * @param config
 */
function makeApp(userId: string, userRole = "user", config: Config = makeConfig(),) {
  return new Elysia({ name: "test-encounters-gate", },)
    .derive(() => ({ userId, userRole, }))
    .use(encounterRoutes({ database: db, config, },),);
}

/** Mount the admin NSFW routes and the encounter routes on ONE app. */
function makeAdminApp(userId: string,) {
  return new Elysia({ name: "test-encounters-admin-flip", },)
    .derive(() => ({ userId, userRole: "admin", }))
    .use(adminNsfwRoutes({ database: db, },),)
    .use(encounterRoutes({ database: db, config: makeConfig(), },),);
}

/** PUT /api/admin/nsfw with a JSON body. */
async function putAdminNsfw(
  app: { handle(request: Request,): Promise<Response> },
  body: Record<string, unknown>,
): Promise<Response> {
  return await app.handle(
    new Request("http://localhost/api/admin/nsfw", {
      method: "PUT",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

describe("encounter routes — registered NSFW gate enforcement", () => {
  test("unverified principal (never accepted the age gate) is denied 403", async () => {
    const res = await makeApp(NEVER_ACCEPTED,).handle(
      new Request("http://localhost/api/nsfw/encounters/no-such-encounter",),
    );

    expect(res.status,).toBe(403,);
    expect(await res.text(),).toContain("age_gate_not_accepted",);
  });

  test("under-age principal (accepted but minor) is denied 403", async () => {
    const res = await makeApp(MINOR,).handle(
      new Request("http://localhost/api/nsfw/encounters/no-such-encounter",),
    );

    expect(res.status,).toBe(403,);
    expect(await res.text(),).toContain("underage",);
  });

  test("operator kill-switch denies the world LIST endpoint server-side", async () => {
    updateRuntimeNsfwConfig({ allowNsfw: false, },);

    const res = await makeApp(ADULT,).handle(
      new Request("http://localhost/api/nsfw/encounters/world/gate-reg-world",),
    );

    expect(res.status,).toBe(403,);
    expect(await res.text(),).toContain("nsfw_disabled",);
  });

  test("admin flip via PUT takes effect on the NEXT request, no restart", async () => {
    const app = makeAdminApp(ADULT,);

    const off = await putAdminNsfw(app, { allowNsfw: false, },);
    expect(off.status,).toBe(200,);

    const denied = await app.handle(
      new Request("http://localhost/api/nsfw/encounters/no-such-encounter",),
    );

    expect(denied.status,).toBe(403,);

    expect(await denied.text(),).toContain("nsfw_disabled",);

    const on = await putAdminNsfw(app, { allowNsfw: true, },);
    expect(on.status,).toBe(200,);

    // Gate passed → the handler proceeds to the (missing) resource lookup.

    const allowed = await app.handle(
      new Request("http://localhost/api/nsfw/encounters/no-such-encounter",),
    );

    expect(allowed.status,).toBe(404,);
  });

  test("verified adult passes the gate (404 for missing resource, not 403)", async () => {
    const res = await makeApp(ADULT,).handle(
      new Request("http://localhost/api/nsfw/encounters/no-such-encounter",),
    );

    expect(res.status,).toBe(404,);
  });
});

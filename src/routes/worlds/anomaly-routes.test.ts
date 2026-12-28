// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Location-anomaly routes: access gates (403 non-owner / 404 unknown world),
 * the owner sweep, and the AnomalyError mapping on place/discover.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertLocations, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { anomalyRoutes, } from "./anomaly-routes";

describe("anomalyRoutes", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let sqlite: Database;
  let ownerId: string;
  let memberId: string;
  let worldId: string;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    ownerId = uid();
    memberId = uid();
    await insertUsers(db, `owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
    await insertUsers(db, `member-${memberId}`, "Member", { id: memberId, } as never,);
    worldId = uid();
    await insertWorlds(db, ownerId, "Anomaly World", { id: worldId, } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  function makeApp(requesterId = ownerId,) {
    const app = new Elysia({ name: `test-anomalies-${requesterId}`, },);
    app.derive(() => ({ userId: requesterId, userRole: "user", }));
    return app.use(anomalyRoutes({ database: db, config: {} as never, },),);
  }

  const base = () => `http://localhost/api/worlds/${worldId}/anomalies`;

  test("GET list on an unknown world is 404", async () => {
    const res = await makeApp().handle(
      new Request(`http://localhost/api/worlds/${uid()}/anomalies?locationId=l1`,),
    );

    expect(res.status,).toBe(404,);
  });

  test("GET list answers for the owner with a location filter", async () => {
    const res = await makeApp().handle(new Request(`${base()}?locationId=loc-1`,),);
    expect([200, 404,],).toContain(res.status,);
    if (res.status === 200) {
      const body = await res.json() as { data: unknown[] };
      expect(Array.isArray(body.data,),).toBe(true,);
    }
  });

  test("POST place is 403 for a non-owner member", async () => {
    const res = await makeApp(memberId,).handle(
      new Request(base(), {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ locationId: "loc-1", name: "Spooky", },),
      },),
    );

    expect(res.status,).toBe(403,);
  });

  test("POST place maps an unknown location to a static 404", async () => {
    const missingLocationId = uid();
    const res = await makeApp().handle(
      new Request(base(), {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ locationId: missingLocationId, name: "Spooky", },),
      },),
    );

    expect(res.status,).toBe(404,);
    const text = await res.text();
    expect(text,).not.toContain(missingLocationId,);
    expect((JSON.parse(text,) as { error?: string }).error,).toBe("Location not found",);
  });

  test("POST sweep by the owner returns a removed count", async () => {
    const res = await makeApp().handle(new Request(`${base()}/sweep`, { method: "POST", },),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { removed: number };
    expect(typeof body.removed,).toBe("number",);
  });

  test("POST discover on an unknown anomaly maps to a static 404", async () => {
    const missingAnomalyId = uid();
    const res = await makeApp().handle(
      new Request(`${base()}/${missingAnomalyId}/discover`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ seed: 42, },),
      },),
    );

    expect(res.status,).toBe(404,);
    const text = await res.text();
    expect(text,).not.toContain(missingAnomalyId,);
    expect((JSON.parse(text,) as { error?: string }).error,).toBe("Anomaly not found",);
  });

  test("B5: invalid input is 400 and unexpected DB faults are static 500", async () => {
    const app = makeApp();
    const blankRes = await app.handle(
      new Request(base(), {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ locationId: "loc-1", name: "   ", },),
      },),
    );

    expect(blankRes.status,).toBe(400,);
    expect((await blankRes.json() as { error?: string }).error,).toBe("Anomaly name must not be blank",);

    const locationId = await insertLocations(db, worldId, "Crash Site",);
    sqlite.run(
      "CREATE TRIGGER b5_fail_anomaly_insert BEFORE INSERT ON location_anomalies BEGIN SELECT RAISE(ABORT, 'driver-internal-token'); END",
    );

    try {
      const dbRes = await app.handle(
        new Request(base(), {
          method: "POST",
          headers: { "content-type": "application/json", },
          body: JSON.stringify({ locationId, name: "Boom", },),
        },),
      );

      expect(dbRes.status,).toBe(500,);
      const text = await dbRes.text();
      expect(text,).not.toContain("driver-internal-token",);
      expect((JSON.parse(text,) as { error?: string }).error,).toBe("Internal server error",);
    } finally {
      sqlite.run("DROP TRIGGER IF EXISTS b5_fail_anomaly_insert",);
    }
  });
});

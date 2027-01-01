import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { seedChatSetupTemplates, } from "../../chat/service";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertLocations, insertLocationStates, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { validateConnections, } from "./location-connections";
import { locationRoutes, } from "./locations-routes";
import type { HandleOpts, } from "./types";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

const BASE = "http://localhost";

/**
 * @param db
 * @param userId
 * @param userRole
 */
function appWithAuth(db: Kysely<DB>, userId: string | null, userRole: string | null,) {
  return new Elysia({ name: "test-worlds-locations", },)
    .derive(() => ({ userId, userRole, }))
    .use(locationRoutes({ database: db, config: {} as Config, } as HandleOpts,),);
}

describe("locationRoutes — delete + connections validation (BUG-location-*)", () => {
  let db: Kysely<DB>;
  let sqlite: TestDb["sqlite"];
  let ownerId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, sqlite, } = await createTestDb());
    await seedChatSetupTemplates(db,);

    ownerId = uid();
    await db
      .insertInto("users",)
      .values({
        id: ownerId,
        username: `user-${ownerId}`,
        display_name: "Owner",
        role: "solo",
        status: "active",
        settings: "{}",
      },)
      .execute();

    // Location auto-chat inserts userId as actor_id in chat_participants
    // (FK → actors.id) — user must have a matching actor row.
    await db
      .insertInto("actors",)
      .values({
        id: ownerId,
        actor_type: "user",
        display_name: "Owner",
        user_id: ownerId,
        owner_id: ownerId,
        agent_type: "none",
        settings: "{}",
        row_version: 0,
        visibility: "private",
        import_spec: "{}",
      },)
      .execute();
  },);

  afterAll(async () => {
    sqlite.close();
  },);

  /**
   * @param app
   * @param body
   */
  async function createLocationViaApi(
    app: { handle: (request: Request,) => Response | Promise<Response> },
    worldId: string,
    body: Record<string, unknown>,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const res = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify(body,),
      },),
    );

    const parsed = (await res.json()) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return { status: res.status, body: {}, };
    }

    return { status: res.status, body: parsed as Record<string, unknown>, };
  }

  test("2.7: DELETE removes location_states first (no FK 500)", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Tavern World", { id: worldId, } as never,);

    const created = await createLocationViaApi(app, worldId, { name: "Tavern", },);
    expect(created.status,).toBe(201,);
    const locId = created.body.id as string;

    // Seed a location_states row for it (as world-state init would).
    await insertLocationStates(db, locId, worldId,);

    const delRes = await app.handle(
      new Request(`${BASE}/api/worlds/${worldId}/locations/${locId}`, { method: "DELETE", },),
    );

    expect(delRes.status,).toBe(204,);

    const states = await db
      .selectFrom("location_states",)
      .select("id",)
      .where("location_id", "=", locId,)
      .execute();

    expect(states,).toHaveLength(0,);

    const loc = await db
      .selectFrom("locations",)
      .select("id",)
      .where("id", "=", locId,)
      .executeTakeFirst();

    expect(loc,).toBeUndefined();
  });

  test("2.8: connections with non-string entries are rejected with 400", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Reject World", { id: worldId, } as never,);

    const created = await createLocationViaApi(app, worldId, { name: "Crossroads", connections: [123, {},], },);
    expect(created.status,).toBe(400,);
    expect(String(created.body.error ?? "",),).toContain("strings",);

    // Nothing persisted.
    const count = await db
      .selectFrom("locations",)
      .select(db.fn.countAll<number>().as("total",),)
      .where("name", "=", "Crossroads",)
      .executeTakeFirst();

    expect(count?.total,).toBe(0,);
  });

  test("2.8: connections referencing a nonexistent location are rejected with 400", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Missing Link World", { id: worldId, } as never,);

    const created = await createLocationViaApi(app, worldId, {
      name: "Bridge to Nowhere",
      connections: [uid(),],
    },);

    expect(created.status,).toBe(400,);
    expect(String(created.body.error ?? "",),).toContain("Invalid connection locations",);

    const count = await db
      .selectFrom("locations",)
      .select(db.fn.countAll<number>().as("total",),)
      .where("name", "=", "Bridge to Nowhere",)
      .executeTakeFirst();

    expect(count?.total,).toBe(0,);
  });

  test("validateConnections rejects a self-link with 400", async () => {
    const worldId = uid();
    await insertWorlds(db, ownerId, "Self Link World", { id: worldId, } as never,);
    const locId = uid();
    await insertLocations(db, worldId, "Mirror Gate", { id: locId, } as never,);

    const res = await validateConnections(db, worldId, [locId,], locId,);

    expect(res,).not.toBeNull();
    expect(res!.status,).toBe(400,);
    const body = (await res!.json()) as { error?: string; message?: string };
    const detail = String(body.error ?? body.message ?? "",);
    expect(detail,).toContain("itself",);
  });

  test("2.8: valid string connections persist as JSON strings only", async () => {
    const app = appWithAuth(db, ownerId, "solo",);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Bridge World", { id: worldId, } as never,);

    // Seed a second location to connect to.
    const otherId = uid();
    await insertLocations(db, worldId, "Forest", { id: otherId, } as never,);

    const created = await createLocationViaApi(app, worldId, { name: "Bridge", connections: [otherId,], },);
    expect(created.status,).toBe(201,);
    const locId = created.body.id as string;

    const row = await db
      .selectFrom("locations",)
      .select("connections",)
      .where("id", "=", locId,)
      .executeTakeFirst();

    expect(row?.connections,).toBe(JSON.stringify([otherId,],),);
    // Stored value must round-trip as strings only.
    const stored = JSON.parse(row?.connections ?? "[]",) as unknown[];
    expect(stored.every((c,) => typeof c === "string"),).toBe(true,);
  });
});

describe("locationRoutes — list q filter", () => {
  let db: Kysely<DB>;
  let sqlite: TestDb["sqlite"];
  let ownerId: string;
  let worldId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, sqlite, } = await createTestDb());
    await seedChatSetupTemplates(db,);

    ownerId = uid();
    await db
      .insertInto("users",)
      .values({
        id: ownerId,
        username: `user-${ownerId}`,
        display_name: "Owner",
        role: "solo",
        status: "active",
        settings: "{}",
      },)
      .execute();

    await db
      .insertInto("actors",)
      .values({
        id: ownerId,
        actor_type: "user",
        display_name: "Owner",
        user_id: ownerId,
        owner_id: ownerId,
        agent_type: "none",
        settings: "{}",
        row_version: 0,
        visibility: "private",
        import_spec: "{}",
      },)
      .execute();

    worldId = uid();
    await insertWorlds(db, ownerId, "Search World", { id: worldId, } as never,);
    await insertLocations(db, worldId, "Cellar Tavern", { id: uid(), } as never,);
    await insertLocations(db, worldId, "Hall Tavern", { id: uid(), } as never,);
    await insertLocations(db, worldId, "Forest Edge", { id: uid(), } as never,);
  },);

  afterAll(async () => {
    sqlite.close();
  },);

  /**
   * @param query
   */
  async function listNames(query: string,): Promise<{ names: string[]; total: number }> {
    const app = appWithAuth(db, ownerId, "solo",);
    const res = await app.handle(new Request(`${BASE}/api/worlds/${worldId}/locations${query}`,),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { data: { name: string }[]; pagination: { total: number } };
    return { names: body.data.map((l,) => l.name), total: body.pagination.total, };
  }

  test("q filters by name substring", async () => {
    const { names, total, } = await listNames("?q=tavern",);
    expect(names,).toEqual(["Cellar Tavern", "Hall Tavern",],);
    expect(total,).toBe(2,);
  });

  test("q is case-insensitive", async () => {
    const { names, total, } = await listNames("?q=TAVERN",);
    expect(names,).toEqual(["Cellar Tavern", "Hall Tavern",],);
    expect(total,).toBe(2,);
  });

  test("empty q returns everything", async () => {
    for (const query of ["", "?q=", "?q=%20%20",]) {
      const { names, total, } = await listNames(query,);
      expect(names,).toEqual(["Cellar Tavern", "Forest Edge", "Hall Tavern",],);
      expect(total,).toBe(3,);
    }
  });

  test("q combines with pagination", async () => {
    const first = await listNames("?q=tavern&pageSize=1&page=1",);
    expect(first.names,).toEqual(["Cellar Tavern",],);
    expect(first.total,).toBe(2,);
    const second = await listNames("?q=tavern&pageSize=1&page=2",);
    expect(second.names,).toEqual(["Hall Tavern",],);
    expect(second.total,).toBe(2,);
  });

  test("q with no match returns an empty list", async () => {
    const { names, total, } = await listNames("?q=zzz-no-such-location",);
    expect(names,).toEqual([],);
    expect(total,).toBe(0,);
  });
});

/**
 * The guest tier (`auth.guestAccess`): an account-less visitor may read the
 * locations of a PUBLIC world — list and detail — and nothing else. Location
 * mutations go through `requireWorldOwner`, which denies the null user id.
 */
describe("locationRoutes — guest tier read access", () => {
  let db: Kysely<DB>;
  let sqlite: TestDb["sqlite"];
  let publicWorldId: string;
  let privateWorldId: string;
  let locationId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, sqlite, } = await createTestDb());

    const ownerId = uid();
    await insertUsers(db, `loc-guest-owner-${ownerId}`, "Loc Guest Owner", { id: ownerId, } as never,);
    publicWorldId = await insertWorlds(db, ownerId, "Guest Public World", { visibility: "public", },);
    privateWorldId = await insertWorlds(db, ownerId, "Guest Private World", { visibility: "private", },);
    locationId = await insertLocations(db, publicWorldId, "Guest Tavern",);
  },);

  afterAll(async () => {
    await sqlite.close();
  },);

  test("a guest lists the locations of a public world", async () => {
    const guest = appWithAuth(db, null, "guest",);
    const res = await guest.handle(new Request(`${BASE}/api/worlds/${publicWorldId}/locations`,),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { data: { id: string; name: string }[]; pagination: { total: number } };
    expect(body.data.map((loc,) => loc.id),).toContain(locationId,);
    expect(body.pagination.total,).toBe(1,);
  });

  test("a guest reads one location of a public world", async () => {
    const guest = appWithAuth(db, null, "guest",);
    const res = await guest.handle(new Request(`${BASE}/api/worlds/${publicWorldId}/locations/${locationId}`,),);
    expect(res.status,).toBe(200,);
    expect(((await res.json()) as { name: string }).name,).toBe("Guest Tavern",);
  });

  test("a guest cannot read the locations of a private world", async () => {
    const guest = appWithAuth(db, null, "guest",);
    const res = await guest.handle(new Request(`${BASE}/api/worlds/${privateWorldId}/locations`,),);
    expect(res.status,).toBe(404,);
  });

  test("a guest cannot create a location", async () => {
    const guest = appWithAuth(db, null, "guest",);
    const res = await guest.handle(
      new Request(`${BASE}/api/worlds/${publicWorldId}/locations`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ name: "Guest Location", },),
      },),
    );

    expect(res.status,).toBe(403,);
  });
});

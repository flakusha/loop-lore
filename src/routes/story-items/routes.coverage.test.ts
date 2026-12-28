// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route-level coverage for the story-item definition and instance plugins.
 *
 * `handlers.coverage.test.ts` drives the handler functions directly, so the
 * thin Elysia wrappers that pick `ctx.userId`/`ctx.userRole`/`ctx.params` and
 * call them were never executed. These tests go through HTTP so a broken
 * param name, a missing ownership guard, or a wrong status code fails here.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { seedChatSetupTemplates, } from "../../chat/service";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertItems, insertUsers, insertWorldItems, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { worldsRoutes, } from "../worlds";
import { storyItemDefinitionsRoutes, } from "./definitions";
import { storyItemInstanceRoutes, } from "./instances";

/**
 * @param db
 * @param id
 * @param name
 */
async function seedUser(db: Kysely<DB>, id: string, name: string,): Promise<void> {
  await insertUsers(db, `user-${id}`, name, { id, } as never,);
  await db
    .insertInto("actors",)
    .values({
      id,
      actor_type: "user",
      display_name: name,
      user_id: id,
      owner_id: id,
      agent_type: "none",
      settings: "{}",
      row_version: 0,
      visibility: "private",
      import_spec: "{}",
    },)
    .execute();
}

describe("story-items route coverage", () => {
  let db: Kysely<DB>;
  const owner = uid();
  const stranger = uid();
  let worldId: string;

  /**
   * @param userId
   * @param userRole
   */
  function app(userId: string | null, userRole: string | null,): Elysia {
    return new Elysia({ name: "test-story-items-routes", },)
      .derive({ as: "scoped", }, () => ({ userId, userRole, }),)
      .use(storyItemDefinitionsRoutes({ database: db, },),)
      .use(storyItemInstanceRoutes({ database: db, },),) as unknown as Elysia;
  }

  /**
   * @param method
   * @param path
   * @param userId
   * @param userRole
   * @param body
   */
  function req(
    method: string,
    path: string,
    userId: string,
    userRole: string,
    body?: unknown,
  ): Promise<Response> {
    return app(userId, userRole,).handle(
      new Request(`http://localhost${path}`, {
        method,
        ...(body === undefined ? {} : {
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify(body,),
        }),
      },),
    );
  }

  /**
   * @param name
   */
  async function createDefinition(name: string,): Promise<string> {
    const res = await req(
      "POST",
      `/api/worlds/${worldId}/items`,
      owner,
      "user",
      { name, category: "weapon", },
    );

    expect(res.status,).toBe(201,);
    const body: { id: string } = await res.json();
    return body.id;
  }

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await seedChatSetupTemplates(db,);
    await seedUser(db, owner, "Owner",);
    await seedUser(db, stranger, "Stranger",);
    const worldsApp = new Elysia({ name: "test-story-items-routes-world", },)
      .derive({ as: "scoped", }, () => ({ userId: owner, userRole: "user", }),)
      .use(worldsRoutes({ database: db, config: {} as never, },),) as unknown as Elysia;

    const res = await worldsApp.handle(
      new Request("http://localhost/api/worlds", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Item World", },),
      },),
    );

    expect(res.status,).toBe(201,);
    const created: { id: string } = await res.json();
    worldId = created.id;
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("POST /worlds/:worldId/items creates a definition the list endpoint returns", async () => {
    const itemId = await createDefinition("Rope",);

    const listed = await req("GET", `/api/worlds/${worldId}/items`, owner, "user",);
    expect(listed.status,).toBe(200,);
    const page: { data: { id: string }[] } = await listed.json();
    expect(page.data.some((row,) => row.id === itemId),).toBe(true,);
  });

  test("item definition bodies reject a description over the 1000-character cap", async () => {
    const over = "x".repeat(1001,);

    const created = await req("POST", `/api/worlds/${worldId}/items`, owner, "user", {
      name: "Overlong",
      description: over,
    },);

    expect(created.status,).toBe(422,);

    const itemId = await createDefinition("Capped",);
    const updated = await req("PUT", `/api/worlds/${worldId}/items/${itemId}`, owner, "user", {
      description: over,
    },);

    expect(updated.status,).toBe(422,);

    const exact = await req("PUT", `/api/worlds/${worldId}/items/${itemId}`, owner, "user", {
      description: "x".repeat(1000,),
    },);

    expect(exact.status,).toBe(200,);
  });

  test("GET /worlds/:worldId/items?category= filters the definition list", async () => {
    const itemId = await createDefinition("Lantern",);

    const weapons = await req("GET", `/api/worlds/${worldId}/items?category=weapon`, owner, "user",);
    const body: { data: { id: string }[] } = await weapons.json();
    expect(body.data.some((row,) => row.id === itemId),).toBe(true,);

    const armor = await req("GET", `/api/worlds/${worldId}/items?category=armor`, owner, "user",);
    const armorBody: { data: { id: string }[] } = await armor.json();
    expect(armorBody.data.some((row,) => row.id === itemId),).toBe(false,);
  });

  test("GET/PUT/DELETE /worlds/:worldId/items/:itemId round-trips one definition", async () => {
    const itemId = await createDefinition("Chisel",);

    const fetched = await req("GET", `/api/worlds/${worldId}/items/${itemId}`, owner, "user",);
    expect(fetched.status,).toBe(200,);
    const before: { name: string } = await fetched.json();
    expect(before.name,).toBe("Chisel",);

    const updated = await req(
      "PUT",
      `/api/worlds/${worldId}/items/${itemId}`,
      owner,
      "user",
      { name: "Mallet", },
    );

    expect(updated.status,).toBe(200,);
    const after: { name: string } = await updated.json();
    expect(after.name,).toBe("Mallet",);

    const deleted = await req("DELETE", `/api/worlds/${worldId}/items/${itemId}`, owner, "user",);
    expect(deleted.status,).toBe(204,);

    const gone = await req("GET", `/api/worlds/${worldId}/items/${itemId}`, owner, "user",);
    expect(gone.status,).toBe(404,);
  });

  test("DELETE /worlds/:worldId/items/:itemId 404s an unknown id and deletes nothing", async () => {
    const res = await req("DELETE", `/api/worlds/${worldId}/items/${uid()}`, owner, "user",);

    expect(res.status,).toBe(404,);
    const body: { error: string } = await res.json();
    expect(body.error,).toMatch(/not found/,);
  });

  test("item definition routes 404 a stranger who does not own the world", async () => {
    const itemId = await createDefinition("Relic",);

    expect((await req("GET", `/api/worlds/${worldId}/items`, stranger, "user",)).status,).toBe(404,);
    expect((await req("GET", `/api/worlds/${worldId}/items/${itemId}`, stranger, "user",)).status,).toBe(404,);
    expect(
      (await req("PUT", `/api/worlds/${worldId}/items/${itemId}`, stranger, "user", { name: "X", },)).status,
    ).toBe(404,);

    expect(
      (await req("DELETE", `/api/worlds/${worldId}/items/${itemId}`, stranger, "user",)).status,
    ).toBe(404,);

    const stillThere = await req("GET", `/api/worlds/${worldId}/items/${itemId}`, owner, "user",);
    expect(stillThere.status,).toBe(200,);
  });

  test("POST/GET item-instances place an instance and both list routes return it", async () => {
    const itemId = await createDefinition("Torch",);
    const locationId = uid();
    await db
      .insertInto("locations",)
      .values({ id: locationId, world_id: worldId, name: "Cave", connections: "[]", },)
      .execute();

    const placed = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances`,
      owner,
      "user",
      { itemId, locationId, quantity: 3, },
    );

    expect(placed.status,).toBe(201,);
    const { id: instanceId, } = await placed.json();

    const all = await req("GET", `/api/worlds/${worldId}/item-instances`, owner, "user",);
    expect(all.status,).toBe(200,);
    const rows: { id: string; quantity: number }[] = await all.json();
    expect(rows.some((row,) => row.id === instanceId && row.quantity === 3),).toBe(true,);

    const byItem = await req("GET", `/api/worlds/${worldId}/items/${itemId}/instances`, owner, "user",);
    expect(byItem.status,).toBe(200,);
    const byItemRows: { id: string }[] = await byItem.json();
    expect(byItemRows.some((row,) => row.id === instanceId),).toBe(true,);

    const filtered = await req(
      "GET",
      `/api/worlds/${worldId}/item-instances?locationId=${locationId}`,
      owner,
      "user",
    );

    const filteredRows: { id: string }[] = await filtered.json();
    expect(filteredRows.some((row,) => row.id === instanceId),).toBe(true,);

    const elsewhere = await req(
      "GET",
      `/api/worlds/${worldId}/item-instances?locationId=${uid()}`,
      owner,
      "user",
    );

    const elsewhereRows: { id: string }[] = await elsewhere.json();
    expect(elsewhereRows.some((row,) => row.id === instanceId),).toBe(false,);
  });

  test("POST item-instances 404s foreign references, persists ownerActorId, DELETE 404s unknown ids", async () => {
    const localItem = await createDefinition("Stone",);

    const localLocationId = uid();
    await db
      .insertInto("locations",)
      .values({ id: localLocationId, world_id: worldId, name: "Hill", connections: "[]", },)
      .execute();

    const foreignWorldApp = new Elysia({ name: "test-story-items-routes-world2", },)
      .derive({ as: "scoped", }, () => ({ userId: owner, userRole: "user", }),)
      .use(worldsRoutes({ database: db, config: {} as never, },),) as unknown as Elysia;

    const foreignWorldRes = await foreignWorldApp.handle(
      new Request("http://localhost/api/worlds", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Other World", },),
      },),
    );

    expect(foreignWorldRes.status,).toBe(201,);
    const { id: otherWorldId, } = (await foreignWorldRes.json()) as { id: string };

    const foreignItemRes = await req("POST", `/api/worlds/${otherWorldId}/items`, owner, "user", {
      name: "Foreign Relic",
      category: "weapon",
    },);

    expect(foreignItemRes.status,).toBe(201,);
    const { id: foreignItemId, } = (await foreignItemRes.json()) as { id: string };

    const foreignLocationId = uid();
    await db
      .insertInto("locations",)
      .values({ id: foreignLocationId, world_id: otherWorldId, name: "Far Cave", connections: "[]", },)
      .execute();

    const badItem = await req("POST", `/api/worlds/${worldId}/item-instances`, owner, "user", {
      itemId: foreignItemId,
      locationId: localLocationId,
    },);

    expect(badItem.status,).toBe(404,);
    const badLocation = await req("POST", `/api/worlds/${worldId}/item-instances`, owner, "user", {
      itemId: localItem,
      locationId: foreignLocationId,
    },);

    expect(badLocation.status,).toBe(404,);

    const rows = await db.selectFrom("world_items",).where("world_id", "=", worldId,).selectAll().execute();
    expect(rows.some((row,) => row.item_id === foreignItemId),).toBe(false,);
    expect(rows.some((row,) => row.item_id === localItem && row.location_id === foreignLocationId),).toBe(
      false,
    );

    const owned = await req("POST", `/api/worlds/${worldId}/item-instances`, owner, "user", {
      itemId: localItem,
      locationId: localLocationId,
      ownerActorId: owner,
    },);

    expect(owned.status,).toBe(201,);
    const { id: ownedId, } = (await owned.json()) as { id: string };
    const ownedRow = await db.selectFrom("world_items",).where("id", "=", ownedId,).selectAll().executeTakeFirst();
    expect(ownedRow?.owner_actor_id,).toBe(owner,);

    const unknownDelete = await req(
      "DELETE",
      `/api/worlds/${worldId}/item-instances/${uid()}`,
      owner,
      "user",
    );

    expect(unknownDelete.status,).toBe(404,);
  });

  test("transfer moves an instance and DELETE removes it", async () => {
    const itemId = await createDefinition("Coin",);

    const placed = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances`,
      owner,
      "user",
      { itemId, quantity: 2, },
    );

    expect(placed.status,).toBe(201,);
    const { id: instanceId, } = await placed.json();

    const moved = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances/${instanceId}/transfer`,
      owner,
      "user",
      { quantity: 1, toActorId: owner, },
    );

    expect(moved.status,).toBe(200,);

    const destroyed = await req("DELETE", `/api/worlds/${worldId}/item-instances/${instanceId}`, owner, "user",);
    expect(destroyed.status,).toBe(204,);

    const remaining = await req("GET", `/api/worlds/${worldId}/items/${itemId}/instances`, owner, "user",);
    const remainingRows: { id: string }[] = await remaining.json();
    expect(remainingRows.some((row,) => row.id === instanceId),).toBe(false,);
  });

  test("instance routes 404 a stranger who does not own the world", async () => {
    const itemId = await createDefinition("Key",);

    const placed = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances`,
      owner,
      "user",
      { itemId, },
    );

    expect(placed.status,).toBe(201,);
    const { id: instanceId, } = await placed.json();

    const deniedPlace = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances`,
      stranger,
      "user",
      { itemId, },
    );

    expect(deniedPlace.status,).toBe(404,);

    expect((await req("GET", `/api/worlds/${worldId}/item-instances`, stranger, "user",)).status,).toBe(404,);
    expect(
      (await req("GET", `/api/worlds/${worldId}/items/${itemId}/instances`, stranger, "user",)).status,
    ).toBe(404,);

    const deniedTransfer = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances/${instanceId}/transfer`,
      stranger,
      "user",
      { quantity: 1, },
    );

    expect(deniedTransfer.status,).toBe(404,);
    expect(
      (await req("DELETE", `/api/worlds/${worldId}/item-instances/${instanceId}`, stranger, "user",)).status,
    ).toBe(404,);
  });

  test("definitions POST rejects a non-array properties.effects with 400", async () => {
    const res = await req("POST", `/api/worlds/${worldId}/items`, owner, "user", {
      name: "Bad Effects",
      properties: { effects: "x", },
    },);

    expect(res.status,).toBe(400,);
    const body: { error: string } = await res.json();
    expect(body.error,).toMatch(/effects must be an array/,);
  });

  test("definitions PUT rejects a non-array properties.effects with 400", async () => {
    const itemId = await createDefinition("Hexed Charm",);

    const res = await req("PUT", `/api/worlds/${worldId}/items/${itemId}`, owner, "user", {
      properties: { effects: "x", },
    },);

    expect(res.status,).toBe(400,);
    const body: { error: string } = await res.json();
    expect(body.error,).toMatch(/effects must be an array/,);
  });

  describe("PATCH /worlds/:worldId/item-instances/:instanceId", () => {
    /** Seed an item definition and a durable instance directly. */
    async function seedInstance(
      name: string,
      opts?: { maxStack?: number; quantity?: number; durable?: { max: number; current: number; active: number } },
    ): Promise<{ itemId: string; instanceId: string; quantity: number }> {
      const itemId = uid();
      await insertItems(db, worldId, name, "weapon", {
        id: itemId,
        ...(opts?.maxStack === undefined ? {} : { max_stack: opts.maxStack, }),
      } as never,);

      const instanceId = uid();
      await insertWorldItems(db, worldId, itemId, {
        id: instanceId,
        quantity: opts?.quantity ?? 1,
        ...(opts?.durable
          ? {
            max_durability: opts.durable.max,
            current_durability: opts.durable.current,
            is_active: opts.durable.active,
          }
          : {}),
      } as never,);

      return { itemId, instanceId, quantity: opts?.quantity ?? 1, };
    }

    test("updates quantity, visibility, and durability, returning the updated row", async () => {
      const { instanceId, } = await seedInstance("Patch Sword", {
        maxStack: 10,
        quantity: 2,
        durable: { max: 100, current: 50, active: 1, },
      },);

      const quantityRes = await req(
        "PATCH",
        `/api/worlds/${worldId}/item-instances/${instanceId}`,
        owner,
        "user",
        { quantity: 7, },
      );

      expect(quantityRes.status,).toBe(200,);
      const quantityBody: { id: string; quantity: number } = await quantityRes.json();
      expect(quantityBody.id,).toBe(instanceId,);
      expect(quantityBody.quantity,).toBe(7,);

      const visibilityRes = await req(
        "PATCH",
        `/api/worlds/${worldId}/item-instances/${instanceId}`,
        owner,
        "user",
        { visibility: "hidden", },
      );

      expect(visibilityRes.status,).toBe(200,);
      const visibilityBody: { visibility: string } = await visibilityRes.json();
      expect(visibilityBody.visibility,).toBe("hidden",);

      const durabilityRes = await req(
        "PATCH",
        `/api/worlds/${worldId}/item-instances/${instanceId}`,
        owner,
        "user",
        { currentDurability: 0, },
      );

      expect(durabilityRes.status,).toBe(200,);

      const row = await db.selectFrom("world_items",).selectAll().where("id", "=", instanceId,)
        .executeTakeFirstOrThrow();

      expect(row.current_durability,).toBe(0,);
      expect(row.is_active,).toBe(0,);
    });

    test("400s an empty body without changing the row", async () => {
      const { instanceId, quantity, } = await seedInstance("Empty Patch", { quantity: 4, },);

      const res = await req("PATCH", `/api/worlds/${worldId}/item-instances/${instanceId}`, owner, "user", {},);
      expect(res.status,).toBe(400,);

      const row = await db.selectFrom("world_items",).select("quantity",).where("id", "=", instanceId,)
        .executeTakeFirst();

      expect(row?.quantity,).toBe(quantity,);
    });

    test("400s invalid quantity and max_stack overflow", async () => {
      const { instanceId, } = await seedInstance("Stacked Vial", { maxStack: 3, quantity: 1, },);
      const base = `/api/worlds/${worldId}/item-instances/${instanceId}`;

      expect((await req("PATCH", base, owner, "user", { quantity: 0, },)).status,).toBe(400,);
      expect((await req("PATCH", base, owner, "user", { quantity: -2, },)).status,).toBe(400,);
      expect((await req("PATCH", base, owner, "user", { quantity: 4, },)).status,).toBe(400,);

      const row = await db.selectFrom("world_items",).select("quantity",).where("id", "=", instanceId,)
        .executeTakeFirst();

      expect(row?.quantity,).toBe(1,);
    });

    test("400s durability changes on non-durable instances and above max", async () => {
      const { instanceId: nonDurable, } = await seedInstance("Loose Coin", { quantity: 1, },);
      expect(
        (await req("PATCH", `/api/worlds/${worldId}/item-instances/${nonDurable}`, owner, "user", {
          currentDurability: 5,
        },))
          .status,
      ).toBe(400,);

      const { instanceId: durable, } = await seedInstance("Cracked Shield", {
        durable: { max: 30, current: 30, active: 1, },
      },);

      expect(
        (await req("PATCH", `/api/worlds/${worldId}/item-instances/${durable}`, owner, "user", {
          currentDurability: 31,
        },))
          .status,
      ).toBe(400,);
    });

    test("404s unknown ids and foreign-world ids", async () => {
      await seedInstance("Local Anchor", { quantity: 1, },);

      expect(
        (await req("PATCH", `/api/worlds/${worldId}/item-instances/${uid()}`, owner, "user", { quantity: 1, },)).status,
      )
        .toBe(404,);

      const foreignUserId = uid();
      await insertUsers(db, `user-${foreignUserId}`, "Patch Foreign", { id: foreignUserId, } as never,);
      const foreignWorldId = uid();
      await insertWorlds(db, foreignUserId, "Patch Foreign World", { id: foreignWorldId, } as never,);
      const foreignItemId = uid();
      await insertItems(db, foreignWorldId, "Foreign Coin", "weapon", { id: foreignItemId, } as never,);
      const foreignInstanceId = uid();
      await insertWorldItems(db, foreignWorldId, foreignItemId, { id: foreignInstanceId, quantity: 1, } as never,);

      expect(
        (await req("PATCH", `/api/worlds/${worldId}/item-instances/${foreignInstanceId}`, owner, "user", {
          quantity: 2,
        },))
          .status,
      ).toBe(404,);
    });

    test("404s a non-owner stranger like the sibling instance routes", async () => {
      const { instanceId, quantity, } = await seedInstance("Guarded Relic", { quantity: 2, },);

      const res = await req(
        "PATCH",
        `/api/worlds/${worldId}/item-instances/${instanceId}`,
        stranger,
        "user",
        { quantity: 9, },
      );

      expect(res.status,).toBe(404,);

      const row = await db.selectFrom("world_items",).select("quantity",).where("id", "=", instanceId,)
        .executeTakeFirst();

      expect(row?.quantity,).toBe(quantity,);
    });

    test("422s a malformed body and rejects identity-field patches", async () => {
      const { instanceId, itemId, quantity, } = await seedInstance("Strict Vial", { maxStack: 5, quantity: 1, },);
      const base = `/api/worlds/${worldId}/item-instances/${instanceId}`;

      expect((await req("PATCH", base, owner, "user", { quantity: "three", },)).status,).toBe(422,);

      const identityRes = await req("PATCH", base, owner, "user", { itemId, locationId: uid(), },);
      expect([400, 422,],).toContain(identityRes.status,);

      const row = await db.selectFrom("world_items",).select("quantity",).where("id", "=", instanceId,)
        .executeTakeFirst();

      expect(row?.quantity,).toBe(quantity,);
    });
  });

  test("transfer of an actor-carried instance requires that actor's owner", async () => {
    const itemId = await createDefinition("Pendant",);

    const deniedPlace = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances`,
      owner,
      "user",
      { itemId, quantity: 1, ownerActorId: stranger, },
    );

    expect(deniedPlace.status,).toBe(403,);

    const placed = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances`,
      stranger,
      "admin",
      { itemId, quantity: 1, ownerActorId: stranger, },
    );

    expect(placed.status,).toBe(201,);
    const { id: instanceId, } = (await placed.json()) as { id: string };

    // The world owner does not own the carrying actor: taking the item and
    // dumping it into a location are both denied with the sibling 403.
    const takenByOwner = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances/${instanceId}/transfer`,
      owner,
      "user",
      { quantity: 1, toActorId: owner, },
    );

    expect(takenByOwner.status,).toBe(403,);

    const dumpLocationId = uid();
    await db
      .insertInto("locations",)
      .values({ id: dumpLocationId, world_id: worldId, name: "Vault", connections: "[]", },)
      .execute();

    const dumpedByOwner = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances/${instanceId}/transfer`,
      owner,
      "user",
      { quantity: 1, toLocationId: dumpLocationId, },
    );

    expect(dumpedByOwner.status,).toBe(403,);

    const destination = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances/${instanceId}/transfer`,
      stranger,
      "user",
      { quantity: 1, toActorId: owner, },
    );

    // The carrying actor's owner may not hand the item to a foreign actor either.
    expect(destination.status,).toBe(403,);

    // Unknown destination actor answers 404 like the actor-items sibling.
    const unknownActor = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances/${instanceId}/transfer`,
      stranger,
      "user",
      { quantity: 1, toActorId: uid(), },
    );

    expect(unknownActor.status,).toBe(404,);

    // Owner path: the world owner who is also the carrying actor's owner may
    // move the item; the full transfer deletes the source row and lands a new
    // one at the destination with no actor owner.
    const locationId = uid();
    await db
      .insertInto("locations",)
      .values({ id: locationId, world_id: worldId, name: "Shrine", connections: "[]", },)
      .execute();

    const ownActorId = uid();
    await db
      .insertInto("actors",)
      .values({
        id: ownActorId,
        actor_type: "user",
        display_name: "Owner Companion",
        user_id: stranger,
        owner_id: owner,
        agent_type: "none",
        settings: "{}",
        row_version: 0,
        visibility: "private",
        import_spec: "{}",
      },)
      .execute();

    const ownPlaced = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances`,
      owner,
      "user",
      { itemId, quantity: 1, ownerActorId: ownActorId, },
    );

    expect(ownPlaced.status,).toBe(201,);
    const { id: ownInstanceId, } = (await ownPlaced.json()) as { id: string };

    const movedByActorOwner = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances/${ownInstanceId}/transfer`,
      owner,
      "user",
      { quantity: 1, toLocationId: locationId, },
    );

    expect(movedByActorOwner.status,).toBe(200,);
    const sourceGone = await db.selectFrom("world_items",).where("id", "=", ownInstanceId,).selectAll()
      .executeTakeFirst();

    expect(sourceGone,).toBeUndefined();

    const landed = await db
      .selectFrom("world_items",)
      .where("item_id", "=", itemId,)
      .where("location_id", "=", locationId,)
      .selectAll()
      .execute();

    expect(landed.some((row,) => row.owner_actor_id === null),).toBe(true,);

    // admin.character override: the world owner with the admin role may move
    // a foreign actor-carried row, matching the actor-items siblings.
    const deniedForStranger = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances`,
      owner,
      "user",
      { itemId, quantity: 1, ownerActorId: stranger, },
    );

    expect(deniedForStranger.status,).toBe(403,);

    const placedForStranger = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances`,
      stranger,
      "admin",
      { itemId, quantity: 1, ownerActorId: stranger, },
    );

    expect(placedForStranger.status,).toBe(201,);
    const { id: adminTargetId, } = (await placedForStranger.json()) as { id: string };

    const movedByAdmin = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances/${adminTargetId}/transfer`,
      owner,
      "admin",
      { quantity: 1, toLocationId: locationId, },
    );

    expect(movedByAdmin.status,).toBe(200,);
    const adminSourceGone = await db.selectFrom("world_items",).where("id", "=", adminTargetId,).selectAll()
      .executeTakeFirst();

    expect(adminSourceGone,).toBeUndefined();
  });

  test("location-to-location transfer by the world owner is unchanged", async () => {
    const itemId = await createDefinition("Anvil",);

    const fromLocationId = uid();
    const toLocationId = uid();
    await db
      .insertInto("locations",)
      .values([
        { id: fromLocationId, world_id: worldId, name: "Forge", connections: "[]", },
        { id: toLocationId, world_id: worldId, name: "Market", connections: "[]", },
      ],)
      .execute();

    const placed = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances`,
      owner,
      "user",
      { itemId, locationId: fromLocationId, quantity: 1, },
    );

    expect(placed.status,).toBe(201,);
    const { id: instanceId, } = (await placed.json()) as { id: string };

    const moved = await req(
      "POST",
      `/api/worlds/${worldId}/item-instances/${instanceId}/transfer`,
      owner,
      "user",
      { quantity: 1, toLocationId, },
    );

    expect(moved.status,).toBe(200,);
    const sourceGone = await db.selectFrom("world_items",).where("id", "=", instanceId,).selectAll().executeTakeFirst();
    expect(sourceGone,).toBeUndefined();
    const landed = await db
      .selectFrom("world_items",)
      .where("item_id", "=", itemId,)
      .where("location_id", "=", toLocationId,)
      .selectAll()
      .execute();

    expect(landed.length,).toBe(1,);
  });

  test("POST/PATCH/DELETE deny the world owner on a foreign actor-carried instance, allow the actor owner", async () => {
    const itemId = await createDefinition("Carried Relic",);
    const base = `/api/worlds/${worldId}/item-instances`;

    // Actor X (`stranger`) is owned by user B, while user A (`owner`) owns the
    // world. B holds admin.world so it can write into A's world.
    const deniedPost = await req("POST", base, owner, "user", { itemId, quantity: 1, ownerActorId: stranger, },);
    expect(deniedPost.status,).toBe(403,);

    const allowedPost = await req("POST", base, stranger, "admin", { itemId, quantity: 2, ownerActorId: stranger, },);
    expect(allowedPost.status,).toBe(201,);
    const { id: instanceId, } = (await allowedPost.json()) as { id: string };

    const deniedPatch = await req("PATCH", `${base}/${instanceId}`, owner, "user", { visibility: "hidden", },);
    expect(deniedPatch.status,).toBe(403,);
    const unchanged = await db.selectFrom("world_items",).select("quantity",).where("id", "=", instanceId,)
      .executeTakeFirst();

    expect(unchanged?.quantity,).toBe(2,);

    const allowedPatch = await req("PATCH", `${base}/${instanceId}`, stranger, "admin", { visibility: "hidden", },);
    expect(allowedPatch.status,).toBe(200,);

    const deniedDelete = await req("DELETE", `${base}/${instanceId}`, owner, "user",);
    expect(deniedDelete.status,).toBe(403,);
    const stillThere = await db.selectFrom("world_items",).select("id",).where("id", "=", instanceId,)
      .executeTakeFirst();

    expect(stillThere?.id,).toBe(instanceId,);

    const allowedDelete = await req("DELETE", `${base}/${instanceId}`, stranger, "admin",);
    expect(allowedDelete.status,).toBe(204,);
  });

  test("GET /items/pending validates worldId and declares error responses", async () => {
    const bad = await req("GET", "/api/worlds/not-a-uuid/items/pending", owner, "user",);
    expect(bad.status,).toBe(422,);

    const ok = await req("GET", `/api/worlds/${worldId}/items/pending`, owner, "user",);
    expect(ok.status,).toBe(200,);
  });
});

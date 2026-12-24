// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Owner-authority gap tests for the chats extras endpoints
 * (epic-chat-multi-ownership).
 *
 * The `isChatOwner` sweep changed three endpoints' 404-guard from
 * `chat.created_by === userId` to the owners set; no suite exercised them,
 * so the per-module coverage floor flags `extras.ts`. These tests pin the
 * authority contract per touched endpoint: owner-200 / outsider-404.
 *
 * Parallel-safety: every test builds its own private DB via createTestDb()
 * and destroys it before returning; all ids are file-scoped random UUIDs, so
 * tests are order-independent and safe to run concurrently with other files.
 */
import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { Config, } from "../../config/schema";
import { createConfigSchema, } from "../../config/schema-class";
import { ActorType, AgentType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertLocations,
  insertPersonas,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { extrasRoutes, } from "./extras";
import type { HandlerOpts, } from "./types";

const OWNER_ID = randomUUID();
const OUTSIDER_ID = randomUUID();
const STRANGER_ID = randomUUID();
const CHAT_ID = randomUUID();
const WORLD_ID = randomUUID();
const LOCATION_ID = randomUUID();

/** Build the extras route app with a fixed session identity injected. */
function makeApp(db: Kysely<DB>, userId: string,) {
  const config = createConfigSchema().defaults as Config;
  return new Elysia()
    // NOTE: `solo` holds "*" (admin bypass) — plain `user` lets the owners set decide.
    .derive(() => ({ userId, userRole: "user", }))
    .use(extrasRoutes({ database: db, config, } as unknown as HandlerOpts,),);
}

/**
 * Seed owner + outsider users/actors and an owner-created chat
 * bound to a world + location. `insertChats` seeds the creator's
 * `chat_owners` row (mirrors the production create path).
 */
async function seed(db: Kysely<DB>,): Promise<void> {
  await insertUsers(db, `owner-${OWNER_ID}`, "Owner", { id: OWNER_ID, } as never,);
  await insertActors(db, "Owner", { id: OWNER_ID, user_id: OWNER_ID, owner_id: OWNER_ID, } as never,);
  await insertUsers(db, `out-${OUTSIDER_ID}`, "Outsider", { id: OUTSIDER_ID, } as never,);
  await insertActors(db, "Outsider", { id: OUTSIDER_ID, user_id: OUTSIDER_ID, owner_id: OUTSIDER_ID, } as never,);
  await insertUsers(db, `str-${STRANGER_ID}`, "Stranger", { id: STRANGER_ID, } as never,);
  await insertActors(db, "Stranger", { id: STRANGER_ID, user_id: STRANGER_ID, owner_id: STRANGER_ID, } as never,);

  await insertWorlds(db, OWNER_ID, "World", { id: WORLD_ID, } as never,);
  await insertChats(db, "Party", OWNER_ID, {
    id: CHAT_ID,
    world_id: WORLD_ID,
  } as never,);

  await insertLocations(db, WORLD_ID, "Tavern", { id: LOCATION_ID, } as never,);
  await insertChatParticipants(db, CHAT_ID, OWNER_ID,);
  await insertChatParticipants(db, CHAT_ID, OUTSIDER_ID,);
}

/** PUT helper for the location endpoint. */
function putLocation(db: Kysely<DB>, asUserId: string, body: unknown,) {
  return makeApp(db, asUserId,).handle(
    new Request(`http://localhost/api/chats/${CHAT_ID}/location`, {
      method: "PUT",
      headers: { "content-type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

/** PUT helper for the persona endpoint. */
function putPersona(db: Kysely<DB>, asUserId: string, body: unknown,) {
  return makeApp(db, asUserId,).handle(
    new Request(`http://localhost/api/chats/${CHAT_ID}/persona`, {
      method: "PUT",
      headers: { "content-type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

/** PUT helper for the impersonate endpoint. */
function putImpersonate(
  db: Kysely<DB>,
  asUserId: string,
  body: unknown,
  chatId: string = CHAT_ID,
) {
  return makeApp(db, asUserId,).handle(
    new Request(`http://localhost/api/chats/${chatId}/impersonate`, {
      method: "PUT",
      headers: { "content-type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

describe("extrasRoutes — owners-set authority (epic-chat-multi-ownership)", () => {
  test("PUT /location 200: owner clears the current location", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await putLocation(db, OWNER_ID, { locationId: null, },);
    expect(res.status,).toBe(200,);
    const json = (await res.json()) as { ok: boolean; current_location_id: null };
    expect(json.ok,).toBe(true,);
    expect(json.current_location_id,).toBeNull();

    await db.destroy();
  });

  test("PUT /location 404: non-owner participant without an owners row", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await putLocation(db, OUTSIDER_ID, { locationId: null, },);
    expect(res.status,).toBe(404,);

    await db.destroy();
  });

  test("PUT /persona 200: owner sets a persona on their participant row", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await putPersona(db, OWNER_ID, { personaId: null, },);
    expect(res.status,).toBe(200,);
    const json = (await res.json()) as { ok: boolean };
    expect(json.ok,).toBe(true,);

    await db.destroy();
  });

  test("PUT /persona 200: non-owner participant sets their own persona", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await putPersona(db, OUTSIDER_ID, { personaId: null, },);
    expect(res.status,).toBe(200,);

    await db.destroy();
  });

  test("PUT /persona 404: caller with no participant row", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await putPersona(db, STRANGER_ID, { personaId: null, },);
    expect(res.status,).toBe(404,);

    await db.destroy();
  });

  test("PUT /persona 200: writes only the caller row, never another participant row", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    const ownerPersonaId = randomUUID();
    const outsiderPersonaId = randomUUID();
    await insertPersonas(db, OWNER_ID, "Owner Persona", { id: ownerPersonaId, },);
    await insertPersonas(db, OUTSIDER_ID, "Outsider Persona", { id: outsiderPersonaId, },);
    await db
      .updateTable("chat_participants",)
      .set({ persona_id: ownerPersonaId, },)
      .where("chat_id", "=", CHAT_ID,)
      .where("actor_id", "=", OWNER_ID,)
      .execute();

    const res = await putPersona(db, OUTSIDER_ID, { personaId: outsiderPersonaId, },);
    expect(res.status,).toBe(200,);

    const rows = await db
      .selectFrom("chat_participants",)
      .select(["actor_id", "persona_id",],)
      .where("chat_id", "=", CHAT_ID,)
      .where("actor_id", "in", [OWNER_ID, OUTSIDER_ID,],)
      .execute();

    const personaByActor = new Map(rows.map((row,): [string, string | null,] => [row.actor_id, row.persona_id,]),);
    expect(personaByActor.get(OWNER_ID,),).toBe(ownerPersonaId,);
    expect(personaByActor.get(OUTSIDER_ID,),).toBe(outsiderPersonaId,);

    await db.destroy();
  });

  test("PUT /impersonate 200: owner clears impersonation", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await putImpersonate(db, OWNER_ID, { impersonateActorId: null, },);
    expect(res.status,).toBe(200,);
    const json = (await res.json()) as { ok: boolean };
    expect(json.ok,).toBe(true,);

    await db.destroy();
  });

  test("PUT /impersonate 200: non-owner participant clears their own impersonation", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await putImpersonate(db, OUTSIDER_ID, { impersonateActorId: null, },);
    expect(res.status,).toBe(200,);

    await db.destroy();
  });

  test("PUT /impersonate 404: non-participant is denied", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await putImpersonate(db, STRANGER_ID, { impersonateActorId: null, },);
    expect(res.status,).toBe(404,);

    await db.destroy();
  });

  test("PUT /impersonate 200: writes only the caller row, never another participant row", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    // The owner row is impersonating the outsider actor; the outsider clearing
    // their own impersonation must leave the owner row untouched.
    await db
      .updateTable("chat_participants",)
      .set({ impersonate_actor_id: OUTSIDER_ID, },)
      .where("chat_id", "=", CHAT_ID,)
      .where("actor_id", "=", OWNER_ID,)
      .execute();

    const res = await putImpersonate(db, OUTSIDER_ID, { impersonateActorId: null, },);
    expect(res.status,).toBe(200,);

    const ownerRow = await db
      .selectFrom("chat_participants",)
      .select(["impersonate_actor_id",],)
      .where("chat_id", "=", CHAT_ID,)
      .where("actor_id", "=", OWNER_ID,)
      .executeTakeFirstOrThrow();

    expect(ownerRow.impersonate_actor_id,).toBe(OUTSIDER_ID,);

    await db.destroy();
  });
});

describe("extrasRoutes — impersonation scope", () => {
  const TARGET_ACTOR_ID = randomUUID();
  const SECOND_CHAT_ID = randomUUID();

  /** Seed a second world chat owned by the outsider at a chosen scope. */
  async function seedSecondChat(
    db: Kysely<DB>,
    scope: { locationId: string | null; timelineId?: string },
  ): Promise<void> {
    await insertChats(db, "Second party", OUTSIDER_ID, {
      id: SECOND_CHAT_ID,
      world_id: WORLD_ID,
      current_location_id: scope.locationId,
      timeline_id: scope.timelineId ?? "prime",
    } as never,);

    await insertChatParticipants(db, SECOND_CHAT_ID, OUTSIDER_ID,);
  }

  /** Seed the base fixtures, a target character, and a location on the owner chat. */
  async function seedScoped(db: Kysely<DB>,): Promise<void> {
    await seed(db,);
    await insertActors(db, "Target Hero", { id: TARGET_ACTOR_ID, } as never,);
    await db
      .updateTable("chats",)
      .set({ current_location_id: LOCATION_ID, },)
      .where("id", "=", CHAT_ID,)
      .execute();
  }

  test("PUT /impersonate 200 persists the actor on the caller participant row", async () => {
    const { db, } = await createTestDb();
    await seedScoped(db,);

    const res = await putImpersonate(db, OWNER_ID, { impersonateActorId: TARGET_ACTOR_ID, },);
    expect(res.status,).toBe(200,);

    const row = await db
      .selectFrom("chat_participants",)
      .select(["impersonate_actor_id",],)
      .where("chat_id", "=", CHAT_ID,)
      .where("actor_id", "=", OWNER_ID,)
      .executeTakeFirstOrThrow();

    expect(row.impersonate_actor_id,).toBe(TARGET_ACTOR_ID,);

    await db.destroy();
  });

  test("PUT /impersonate 400: same (world, location, timeline) already impersonated", async () => {
    const { db, } = await createTestDb();
    await seedScoped(db,);
    await seedSecondChat(db, { locationId: LOCATION_ID, },);

    expect((await putImpersonate(db, OWNER_ID, { impersonateActorId: TARGET_ACTOR_ID, },)).status,).toBe(200,);
    const res = await putImpersonate(
      db,
      OUTSIDER_ID,
      { impersonateActorId: TARGET_ACTOR_ID, },
      SECOND_CHAT_ID,
    );

    expect(res.status,).toBe(400,);
    expect(await res.text(),).toContain("already being impersonated",);

    await db.destroy();
  });

  test("PUT /impersonate 200: same actor is allowed at a different location", async () => {
    const { db, } = await createTestDb();
    await seedScoped(db,);
    const otherLocation = await insertLocations(db, WORLD_ID, "Forest",);
    await seedSecondChat(db, { locationId: otherLocation, },);

    expect((await putImpersonate(db, OWNER_ID, { impersonateActorId: TARGET_ACTOR_ID, },)).status,).toBe(200,);
    const res = await putImpersonate(
      db,
      OUTSIDER_ID,
      { impersonateActorId: TARGET_ACTOR_ID, },
      SECOND_CHAT_ID,
    );

    expect(res.status,).toBe(200,);

    await db.destroy();
  });

  test("PUT /impersonate 200: same actor is allowed on a different timeline", async () => {
    const { db, } = await createTestDb();
    await seedScoped(db,);
    await seedSecondChat(db, { locationId: LOCATION_ID, timelineId: "alt", },);

    expect((await putImpersonate(db, OWNER_ID, { impersonateActorId: TARGET_ACTOR_ID, },)).status,).toBe(200,);
    const res = await putImpersonate(
      db,
      OUTSIDER_ID,
      { impersonateActorId: TARGET_ACTOR_ID, },
      SECOND_CHAT_ID,
    );

    expect(res.status,).toBe(200,);

    await db.destroy();
  });
});

describe("extrasRoutes — assistant impersonation leg", () => {
  const ASSISTANT_ACTOR_ID = randomUUID();
  const HERO_ACTOR_ID = randomUUID();
  const OUTSIDE_ACTOR_ID = randomUUID();

  /** Seed base fixtures plus an assistant actor and a hero character participant. */
  async function seedAssistant(db: Kysely<DB>,): Promise<void> {
    await seed(db,);
    await insertActors(
      db,
      "Assistant",
      {
        id: ASSISTANT_ACTOR_ID,
        actor_type: ActorType.Character,
        agent_type: AgentType.Ai,
        owner_id: OWNER_ID,
      } as never,
    );

    await insertActors(
      db,
      "Hero",
      { id: HERO_ACTOR_ID, actor_type: ActorType.Character, owner_id: OWNER_ID, } as never,
    );

    await insertActors(
      db,
      "Outside",
      { id: OUTSIDE_ACTOR_ID, actor_type: ActorType.Character, owner_id: OWNER_ID, } as never,
    );

    await insertChatParticipants(db, CHAT_ID, ASSISTANT_ACTOR_ID, {},);
    await insertChatParticipants(db, CHAT_ID, HERO_ACTOR_ID, {},);
  }

  async function assistantImpersonationRow(db: Kysely<DB>,) {
    return db
      .selectFrom("chat_participants",)
      .select(["impersonate_actor_id",],)
      .where("chat_id", "=", CHAT_ID,)
      .where("actor_id", "=", ASSISTANT_ACTOR_ID,)
      .executeTakeFirstOrThrow();
  }

  test("PUT /impersonate 200: owner sets impersonation on the assistant row", async () => {
    const { db, } = await createTestDb();
    await seedAssistant(db,);

    const res = await putImpersonate(db, OWNER_ID, {
      impersonateActorId: HERO_ACTOR_ID,
      assistantActorId: ASSISTANT_ACTOR_ID,
    },);

    expect(res.status,).toBe(200,);
    expect((await assistantImpersonationRow(db,)).impersonate_actor_id,).toBe(HERO_ACTOR_ID,);

    await db.destroy();
  });

  test("PUT /impersonate 200: owner clears the assistant impersonation", async () => {
    const { db, } = await createTestDb();
    await seedAssistant(db,);

    expect(
      (await putImpersonate(db, OWNER_ID, {
        impersonateActorId: HERO_ACTOR_ID,
        assistantActorId: ASSISTANT_ACTOR_ID,
      },)).status,
    ).toBe(200,);

    const res = await putImpersonate(db, OWNER_ID, {
      impersonateActorId: null,
      assistantActorId: ASSISTANT_ACTOR_ID,
    },);

    expect(res.status,).toBe(200,);
    expect((await assistantImpersonationRow(db,)).impersonate_actor_id,).toBeNull();

    await db.destroy();
  });

  test("PUT /impersonate 404: target character is not a chat participant", async () => {
    const { db, } = await createTestDb();
    await seedAssistant(db,);

    const res = await putImpersonate(db, OWNER_ID, {
      impersonateActorId: OUTSIDE_ACTOR_ID,
      assistantActorId: ASSISTANT_ACTOR_ID,
    },);

    expect(res.status,).toBe(404,);
    expect(await res.text(),).toContain("not a participant",);
    expect((await assistantImpersonationRow(db,)).impersonate_actor_id,).toBeNull();

    await db.destroy();
  });

  test("PUT /impersonate 404: non-manager cannot drive the assistant leg", async () => {
    const { db, } = await createTestDb();
    await seedAssistant(db,);

    const res = await putImpersonate(db, OUTSIDER_ID, {
      impersonateActorId: HERO_ACTOR_ID,
      assistantActorId: ASSISTANT_ACTOR_ID,
    },);

    expect(res.status,).toBe(404,);
    expect((await assistantImpersonationRow(db,)).impersonate_actor_id,).toBeNull();

    await db.destroy();
  });
});

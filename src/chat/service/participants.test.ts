/**
 * Tests for `updateImpersonation` (chat participant operations).
 *
 * Covers the 1-per-world impersonation constraint: an actor may only be
 * impersonated by one user per world, with private/disconnected chats
 * exempt (no world → no check).
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { ActorType, AgentType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertLocations,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { isChatManager, } from "./owners-core";
import { isAssistantParticipant, updateAssistantImpersonation, updateImpersonation, } from "./participants";

describe("updateImpersonation", () => {
  let db: Kysely<DB>;
  const userA: string = crypto.randomUUID();
  const userB: string = crypto.randomUUID();
  const heroActorId: string = crypto.randomUUID();
  const assistantActorId: string = crypto.randomUUID();
  const assistantHeroId: string = crypto.randomUUID();
  const outsiderCharId: string = crypto.randomUUID();
  const chatAssistant = crypto.randomUUID();
  const worldId = "test-world-impersonation";
  const otherWorldId = "test-world-impersonation-other";
  const chatWorld = crypto.randomUUID();
  const chatWorld2 = crypto.randomUUID();
  const chatOtherWorld = crypto.randomUUID();
  const chatNoWorld = crypto.randomUUID();

  const sharedLocationId = crypto.randomUUID();
  const chatTimeline1 = crypto.randomUUID();
  const chatTimeline2 = crypto.randomUUID();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());

    await insertUsers(db, `user-a-${userA}`, "User A", { id: userA, } as never,);
    await insertUsers(db, `user-b-${userB}`, "User B", { id: userB, } as never,);

    // Participant rows store the user id as actor_id (FK → actors.id),
    // so each user needs an actors row keyed by their own id.
    await insertActors(db, "Player A", { id: userA, user_id: userA, owner_id: userA, } as never,);
    await insertActors(db, "Player B", { id: userB, user_id: userB, owner_id: userB, } as never,);
    await insertActors(db, "Hero", { id: heroActorId, user_id: userB, owner_id: userB, } as never,);

    await db.insertInto("worlds",).values({ id: worldId, name: "World", owner_id: userA, },).execute();
    await db.insertInto("worlds",).values({ id: otherWorldId, name: "Other World", owner_id: userB, },).execute();

    await insertChats(db, "Chat W1", userA, {
      id: chatWorld,
      world_id: worldId,
    } as never,);

    await insertChats(db, "Chat W1b", userA, {
      id: chatWorld2,
      world_id: worldId,
    } as never,);

    await insertChats(db, "Chat W2", userB, {
      id: chatOtherWorld,
      world_id: otherWorldId,
    } as never,);

    await insertChats(db, "Chat No World", userA, { id: chatNoWorld, } as never,);

    // Two chats in the SAME world at the SAME location but on DIFFERENT
    // timelines — the impersonation conflict narrows to the timeline.
    await insertLocations(db, worldId, "Shared Location", { id: sharedLocationId, },);

    await insertChats(db, "Chat T1", userA, {
      id: chatTimeline1,
      world_id: worldId,
      current_location_id: sharedLocationId,
      timeline_id: "prime",
    } as never,);

    await insertChats(db, "Chat T2", userB, {
      id: chatTimeline2,
      world_id: worldId,
      current_location_id: sharedLocationId,
      timeline_id: "alt",
    } as never,);

    await insertChatParticipants(db, chatTimeline1, userA, {},);
    await insertChatParticipants(db, chatTimeline2, userB, {},);

    await insertChatParticipants(db, chatWorld, userA, {},);
    await insertChatParticipants(db, chatWorld2, userA, {},);
    await insertChatParticipants(db, chatWorld2, userB, {},);
    await insertChatParticipants(db, chatOtherWorld, userB, {},);
    await insertChatParticipants(db, chatNoWorld, userA, {},);

    // Assistant-leg fixtures: an AI assistant actor and a character actor
    // participant in a dedicated chat owned by userA (insertChats seeds the
    // creator's chat_owners row).
    await insertActors(
      db,
      "Assistant",
      { id: assistantActorId, actor_type: ActorType.Character, agent_type: AgentType.Ai, owner_id: userA, } as never,
    );

    await insertActors(
      db,
      "Assistant Hero",
      { id: assistantHeroId, actor_type: ActorType.Character, owner_id: userA, } as never,
    );

    await insertActors(
      db,
      "Outsider Char",
      { id: outsiderCharId, actor_type: ActorType.Character, owner_id: userB, } as never,
    );

    await insertChats(db, "Chat Assistant", userA, { id: chatAssistant, world_id: worldId, } as never,);
    await insertChatParticipants(db, chatAssistant, userA, {},);
    await insertChatParticipants(db, chatAssistant, assistantActorId, {},);
    await insertChatParticipants(db, chatAssistant, assistantHeroId, {},);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("returns undefined when clearing impersonation", async () => {
    const result = await updateImpersonation(db, chatWorld, userA, null,);
    expect(result,).toBeUndefined();
  });

  test("sets impersonation on a chat without a world (no conflict check)", async () => {
    const result = await updateImpersonation(db, chatNoWorld, userA, heroActorId,);
    expect(result,).toBeUndefined();

    const row = await db
      .selectFrom("chat_participants",)
      .select("impersonate_actor_id",)
      .where("chat_id", "=", chatNoWorld,)
      .where("actor_id", "=", userA,)
      .executeTakeFirst();

    expect(row?.impersonate_actor_id,).toBe(heroActorId,);
  });

  test("sets impersonation when no other user impersonates the actor in the world", async () => {
    const result = await updateImpersonation(db, chatWorld, userA, heroActorId,);
    expect(result,).toBeUndefined();

    const row = await db
      .selectFrom("chat_participants",)
      .select("impersonate_actor_id",)
      .where("chat_id", "=", chatWorld,)
      .where("actor_id", "=", userA,)
      .executeTakeFirst();

    expect(row?.impersonate_actor_id,).toBe(heroActorId,);
  });

  test("returns bad_request when another user already impersonates the actor in the same world", async () => {
    // Reset shared state first: clear userA's hold, then give the actor to userB.
    await updateImpersonation(db, chatWorld, userA, null,);
    await updateImpersonation(db, chatWorld2, userB, heroActorId,);

    const result = await updateImpersonation(db, chatWorld, userA, heroActorId,);
    expect(result,).toEqual({
      code: "bad_request",
      message: "This character is already being impersonated by another user in this world",
    },);

    // userA's row must NOT have been updated.
    const row = await db
      .selectFrom("chat_participants",)
      .select("impersonate_actor_id",)
      .where("chat_id", "=", chatWorld,)
      .where("actor_id", "=", userA,)
      .executeTakeFirst();

    expect(row?.impersonate_actor_id,).toBeNull();
  });

  test("allows the same user to impersonate the same actor in multiple chats of one world", async () => {
    // userA already impersonates Hero in chatWorld (from the earlier test);
    // clearing userB's hold on chatWorld2 and impersonating Hero there again
    // as the SAME user (userA) must not conflict.
    await updateImpersonation(db, chatWorld2, userB, null,);
    await updateImpersonation(db, chatWorld, userA, heroActorId,);

    const result = await updateImpersonation(db, chatWorld2, userA, heroActorId,);
    expect(result,).toBeUndefined();

    const row = await db
      .selectFrom("chat_participants",)
      .select("impersonate_actor_id",)
      .where("chat_id", "=", chatWorld2,)
      .where("actor_id", "=", userA,)
      .executeTakeFirst();

    expect(row?.impersonate_actor_id,).toBe(heroActorId,);
  });

  test("ignores impersonation conflicts in other worlds", async () => {
    await updateImpersonation(db, chatOtherWorld, userB, heroActorId,);
    await updateImpersonation(db, chatWorld2, userA, null,);

    // userA impersonates Hero in chatWorld (world W1); userB impersonates the
    // same Hero in chatOtherWorld (world W2) — must not conflict.
    const result = await updateImpersonation(db, chatWorld, userA, heroActorId,);
    expect(result,).toBeUndefined();
  });

  test("reports not_found when the chat does not exist", async () => {
    // The update is keyed by the caller's participant row: a no-op must not
    // be reported as success.
    const result = await updateImpersonation(db, "missing-chat", userA, heroActorId,);
    expect(result?.code,).toBe("not_found",);
  });

  test("allows impersonation across different timelines in the same world and location", async () => {
    // userB holds Hero on the 'alt' timeline; userA claiming Hero on the
    // 'prime' timeline of the same world+location must NOT conflict.
    await updateImpersonation(db, chatTimeline2, userB, heroActorId,);

    const result = await updateImpersonation(db, chatTimeline1, userA, heroActorId,);
    expect(result,).toBeUndefined();

    const row = await db
      .selectFrom("chat_participants",)
      .select("impersonate_actor_id",)
      .where("chat_id", "=", chatTimeline1,)
      .where("actor_id", "=", userA,)
      .executeTakeFirst();

    expect(row?.impersonate_actor_id,).toBe(heroActorId,);
  });

  test("rejects a second holder when a chat created without a timeline shares world+location with a 'prime' chat", async () => {
    // Regression: a chat created post-migration with no timeline_id is stored
    // as 'prime' (NOT NULL DEFAULT 'prime', migration 048_chats_timeline_id).
    // When the timeline scope was skipped for a NULL timeline_id, SQLite `=`
    // never matched the NULL row and both users ended up holding the same
    // actor in one world+location.
    const regWorld = "test-world-null-timeline";
    const regLocation = crypto.randomUUID();
    const regHolder = crypto.randomUUID();
    const regClaimer = crypto.randomUUID();
    const regHero = crypto.randomUUID();
    const chatNoTimeline = crypto.randomUUID();
    const chatPrime = crypto.randomUUID();

    await insertUsers(db, `user-null-holder-${regHolder}`, "Holder", { id: regHolder, } as never,);
    await insertUsers(db, `user-null-claimer-${regClaimer}`, "Claimer", { id: regClaimer, } as never,);
    await insertActors(db, "Holder", { id: regHolder, user_id: regHolder, owner_id: regHolder, } as never,);
    await insertActors(db, "Claimer", { id: regClaimer, user_id: regClaimer, owner_id: regClaimer, } as never,);
    await insertActors(db, "Reg Hero", { id: regHero, user_id: regHolder, owner_id: regHolder, } as never,);
    await db.insertInto("worlds",).values({ id: regWorld, name: "Null Timeline World", owner_id: regHolder, },)
      .execute();

    await insertLocations(db, regWorld, "Reg Location", { id: regLocation, },);

    // Created WITHOUT timeline_id — the column default must supply 'prime'.
    await insertChats(db, "No Timeline", regHolder, {
      id: chatNoTimeline,
      world_id: regWorld,
      current_location_id: regLocation,
    } as never,);

    await insertChats(db, "Prime", regClaimer, {
      id: chatPrime,
      world_id: regWorld,
      current_location_id: regLocation,
      timeline_id: "prime",
    } as never,);

    // The default really is applied at insert time, not just on old rows.
    const stored = await db
      .selectFrom("chats",)
      .select("timeline_id",)
      .where("id", "=", chatNoTimeline,)
      .executeTakeFirst();

    expect(stored?.timeline_id,).toBe("prime",);

    await insertChatParticipants(db, chatNoTimeline, regHolder, {},);
    await insertChatParticipants(db, chatPrime, regClaimer, {},);

    const first = await updateImpersonation(db, chatNoTimeline, regHolder, regHero,);
    expect(first,).toBeUndefined();

    const second = await updateImpersonation(db, chatPrime, regClaimer, regHero,);
    expect(second,).toEqual({
      code: "bad_request",
      message: "This character is already being impersonated by another user at this location",
    },);

    const row = await db
      .selectFrom("chat_participants",)
      .select("impersonate_actor_id",)
      .where("chat_id", "=", chatPrime,)
      .where("actor_id", "=", regClaimer,)
      .executeTakeFirst();

    expect(row?.impersonate_actor_id,).toBeNull();
  });

  test("assistant leg sets impersonation on the assistant's own row", async () => {
    const result = await updateAssistantImpersonation(db, {
      chatId: chatAssistant,
      assistant: { kind: "assistant", actorId: assistantActorId, },
      impersonateActorId: assistantHeroId,
      principalUserId: userA,
    },);

    expect(result,).toBeUndefined();

    const row = await db
      .selectFrom("chat_participants",)
      .select("impersonate_actor_id",)
      .where("chat_id", "=", chatAssistant,)
      .where("actor_id", "=", assistantActorId,)
      .executeTakeFirst();

    expect(row?.impersonate_actor_id,).toBe(assistantHeroId,);
  });

  test("assistant leg refuses a principal who is not a chat manager", async () => {
    const result = await updateAssistantImpersonation(db, {
      chatId: chatAssistant,
      assistant: { kind: "assistant", actorId: assistantActorId, },
      impersonateActorId: assistantHeroId,
      principalUserId: userB,
    },);

    expect(result?.code,).toBe("forbidden",);
  });

  test("assistant leg refuses a character who is not a chat participant", async () => {
    const result = await updateAssistantImpersonation(db, {
      chatId: chatAssistant,
      assistant: { kind: "assistant", actorId: assistantActorId, },
      impersonateActorId: outsiderCharId,
      principalUserId: userA,
    },);

    expect(result?.code,).toBe("not_found",);
  });

  test("assistant leg refuses an actor who is not an assistant participant", async () => {
    const result = await updateAssistantImpersonation(db, {
      chatId: chatAssistant,
      assistant: { kind: "assistant", actorId: outsiderCharId, },
      impersonateActorId: assistantHeroId,
      principalUserId: userA,
    },);

    expect(result?.code,).toBe("forbidden",);
  });

  test("assistant leg shares the double-impersonation guard with the user leg", async () => {
    // The assistant already holds assistantHeroId in this world (set above);
    // the user leg in another chat of the same world must be refused.
    const result = await updateImpersonation(db, chatWorld, userA, assistantHeroId,);
    expect(result?.code,).toBe("bad_request",);
  });

  test("assistant leg clears impersonation symmetric to setting it", async () => {
    const result = await updateAssistantImpersonation(db, {
      chatId: chatAssistant,
      assistant: { kind: "assistant", actorId: assistantActorId, },
      impersonateActorId: null,
      principalUserId: userA,
    },);

    expect(result,).toBeUndefined();

    const row = await db
      .selectFrom("chat_participants",)
      .select("impersonate_actor_id",)
      .where("chat_id", "=", chatAssistant,)
      .where("actor_id", "=", assistantActorId,)
      .executeTakeFirst();

    expect(row?.impersonate_actor_id,).toBeNull();
  });

  test("isChatManager grants a chat owner without an admin role", async () => {
    expect(await isChatManager(db, chatAssistant, userA, null,),).toBe(true,);
  });

  test("isChatManager grants an admin.chat holder who is not the owner", async () => {
    expect(await isChatManager(db, chatAssistant, userB, "admin",),).toBe(true,);
  });

  test("isChatManager denies a non-owner without admin.chat", async () => {
    expect(await isChatManager(db, chatAssistant, userB, null,),).toBe(false,);
    expect(await isChatManager(db, chatAssistant, userB, "member",),).toBe(false,);
  });

  test("isChatManager denies a missing chat even for an owner or admin", async () => {
    const missingChatId = crypto.randomUUID();
    expect(await isChatManager(db, missingChatId, userA, null,),).toBe(false,);
    expect(await isChatManager(db, missingChatId, userB, "admin",),).toBe(false,);
  });

  test("isAssistantParticipant accepts an LLM-driven assistant participant", async () => {
    expect(await isAssistantParticipant(db, chatAssistant, assistantActorId,),).toBe(true,);
  });

  test("isAssistantParticipant rejects user and non-agent participants", async () => {
    expect(await isAssistantParticipant(db, chatAssistant, userA,),).toBe(false,);
    expect(await isAssistantParticipant(db, chatAssistant, assistantHeroId,),).toBe(false,);
  });

  test("isAssistantParticipant rejects non-participant and absent actors", async () => {
    expect(await isAssistantParticipant(db, chatAssistant, outsiderCharId,),).toBe(false,);
    expect(await isAssistantParticipant(db, chatAssistant, crypto.randomUUID(),),).toBe(false,);
  });
});

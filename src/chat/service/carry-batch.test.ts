// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Batched carry round trip: >= 2 rows through EVERY batched carry table and
 * > 500 rows through actor_memories to cross the 500-row insert chunk, then
 * per-table row counts and key per-row values in the target chat/world.
 */
import { describe, expect, test, } from "bun:test";
import { MessageRole, } from "../../db/enums";
import { QuestType, } from "../../db/enums-story/quests";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActorMemories,
  insertActors,
  insertChatParticipants,
  insertChatPins,
  insertChats,
  insertChatSections,
  insertGroupInitiatives,
  insertLocations,
  insertLocationStates,
  insertMessages,
  insertNpcStates,
  insertQuestProgress,
  insertQuests,
  insertStoryTurns,
  insertUsers,
  insertVnChoices,
  insertWorlds,
  insertWorldStates,
} from "../../test-utils/insert-helpers";
import { carryHistory, } from "./carry-history";
import { carryLocation, } from "./carry-location";
import { carryMemory, } from "./carry-memory";
import { carryParticipants, } from "./carry-participants";
import { carryPins, } from "./carry-pins";
import { carryState, } from "./carry-state";
import { carryWorldState, } from "./carry-world-state";

const MEMORY_ROWS = 501;

describe("batched carry round trip", () => {
  test("carries >= 2 rows in every batched table and > 500 rows in one", async () => {
    const { db, } = await createTestDb();
    const userId = crypto.randomUUID();
    const actorId = crypto.randomUUID();
    const otherActorId = crypto.randomUUID();
    const sourceWorldId = crypto.randomUUID();
    const targetWorldId = crypto.randomUUID();
    const locationId = crypto.randomUUID();
    const sourceChatId = crypto.randomUUID();
    const newChatId = crypto.randomUUID();

    await insertUsers(db, "carry-user", "Carry User", { id: userId, } as never,);
    await insertActors(db, "Hero", { id: actorId, user_id: userId, owner_id: userId, } as never,);
    await insertActors(db, "Sidekick", { id: otherActorId, user_id: userId, owner_id: userId, } as never,);
    await insertWorlds(db, userId, "Source World", { id: sourceWorldId, } as never,);
    await insertWorlds(db, userId, "Target World", { id: targetWorldId, } as never,);
    await insertLocations(db, sourceWorldId, "Tavern", { id: locationId, } as never,);
    await insertChats(db, "Source", userId, { id: sourceChatId, world_id: sourceWorldId, } as never,);
    await insertChats(db, "Migrated", userId, { id: newChatId, world_id: targetWorldId, } as never,);

    await insertStoryTurns(db, sourceChatId, 1, actorId, "character_action", "prompt one",);
    await insertStoryTurns(db, sourceChatId, 2, actorId, "character_action", "prompt two",);
    await insertQuests(db, sourceWorldId, actorId, "Quest A", QuestType.Discovery, 5, { id: "quest-a", },);
    await insertQuests(db, sourceWorldId, actorId, "Quest B", QuestType.Rescue, 3, { id: "quest-b", },);
    await insertQuestProgress(db, "quest-a", sourceChatId, { progress: 3, },);
    await insertQuestProgress(db, "quest-b", sourceChatId, { progress: 7, },);
    await insertGroupInitiatives(db, sourceChatId, "scene-a", actorId, { score: 12, },);
    await insertGroupInitiatives(db, sourceChatId, "scene-b", otherActorId, { score: 20, },);

    const pinnedMsgIds = [
      await insertMessages(db, sourceChatId, actorId, MessageRole.User, "pinned one",),
      await insertMessages(db, sourceChatId, actorId, MessageRole.User, "pinned two",),
    ];

    for (const messageId of pinnedMsgIds) {
      await insertChatPins(db, sourceChatId, messageId, userId,);
    }

    await insertVnChoices(db, sourceChatId, 0, "open the door", "2026-01-01 00:00:00",);
    await insertVnChoices(db, sourceChatId, 1, "leave it shut", "2026-01-01 00:00:01",);

    await insertChatParticipants(db, sourceChatId, actorId, { role_in_chat: "owner" as never, },);
    await insertChatParticipants(db, sourceChatId, otherActorId, { role_in_chat: "member" as never, },);

    for (let i = 0; i < MEMORY_ROWS; i += 1) {
      await insertActorMemories(db, actorId, `memory ${i}`, {
        source_chat_id: sourceChatId,
      },);
    }

    await insertWorldStates(db, sourceWorldId, "{}", { description: "state one", },);
    await insertWorldStates(db, sourceWorldId, "{}", { description: "state two", },);
    await insertNpcStates(db, otherActorId, sourceWorldId, { health: 5, },);
    await insertNpcStates(db, actorId, sourceWorldId, { health: 9, },);
    await insertLocationStates(db, locationId, sourceWorldId, { atmosphere: "calm", },);
    await insertLocationStates(db, locationId, sourceWorldId, { atmosphere: "tense", },);

    const sourceSections = [
      await insertChatSections(db, sourceChatId, "Act I", { sort_index: 1, },),
      await insertChatSections(db, sourceChatId, "Act II", { sort_index: 2, },),
    ];

    for (const sectionId of sourceSections) {
      await insertMessages(db, sourceChatId, actorId, MessageRole.User, "journey", {
        section_id: sectionId,
      },);
    }

    await carryHistory(db, sourceChatId, newChatId,);
    await carryParticipants(db, sourceChatId, newChatId,);
    await carryMemory(db, sourceChatId, newChatId,);
    await carryLocation(db, sourceChatId, newChatId,);
    await carryState(db, sourceChatId, newChatId,);
    await carryPins(db, sourceChatId, newChatId,);
    await carryWorldState(db, sourceWorldId, targetWorldId,);

    const turns = await db.selectFrom("story_turns",).select("prompt_sent",)
      .where("chat_id", "=", newChatId,).orderBy("turn_number",).execute();

    expect(turns.map((t,) => t.prompt_sent),).toEqual(["prompt one", "prompt two",],);

    const quests = await db.selectFrom("quest_progress",).select("progress",)
      .where("chat_id", "=", newChatId,).orderBy("created_at",).execute();

    expect(quests.length,).toBe(2,);

    const initiatives = await db.selectFrom("group_initiatives",).select("score",)
      .where("chat_id", "=", newChatId,).execute();

    expect(initiatives.map((i,) => i.score).sort(),).toEqual([12, 20,],);

    const pins = await db.selectFrom("chat_pins",).select("message_id",)
      .where("chat_id", "=", newChatId,).execute();

    expect(new Set(pins.map((p,) => p.message_id),),).toEqual(new Set(pinnedMsgIds,),);

    const choices = await db.selectFrom("vn_choices",).select("label",)
      .where("chat_id", "=", newChatId,).orderBy("scene_index",).execute();

    expect(choices.map((c,) => c.label),).toEqual(["open the door", "leave it shut",],);

    const participants = await db.selectFrom("chat_participants",).select("actor_id",)
      .where("chat_id", "=", newChatId,).execute();

    expect(new Set(participants.map((p,) => p.actor_id),),).toEqual(new Set([actorId, otherActorId,],),);

    const memories = await db.selectFrom("actor_memories",).select("content",)
      .where("source_chat_id", "=", newChatId,).execute();

    expect(memories.length,).toBe(MEMORY_ROWS,);
    expect(new Set(memories.map((m,) => m.content),).size,).toBe(MEMORY_ROWS,);

    const worldStates = await db.selectFrom("world_states",).select("description",)
      .where("world_id", "=", targetWorldId,).orderBy("created_at",).execute();

    expect(worldStates.length,).toBe(2,);
    const npcStates = await db.selectFrom("npc_states",).select("health",)
      .where("world_id", "=", targetWorldId,).execute();

    expect(npcStates.map((n,) => n.health).sort(),).toEqual([5, 9,],);
    const locationStates = await db.selectFrom("location_states",).select("atmosphere",)
      .where("world_id", "=", targetWorldId,).execute();

    expect(new Set(locationStates.map((l,) => l.atmosphere),),).toEqual(new Set(["calm", "tense",],),);

    const carriedMsgs = await db.selectFrom("messages",).select(["id", "section_id",],)
      .where("chat_id", "=", newChatId,).where("section_id", "is not", null,).execute();

    expect(carriedMsgs.length,).toBe(2,);
    for (const msg of carriedMsgs) {
      const section = await db.selectFrom("chat_sections",).select(["chat_id", "label",],)
        .where("id", "=", msg.section_id!,).executeTakeFirstOrThrow();

      expect(section.chat_id,).toBe(newChatId,);
      expect(["Act I", "Act II",],).toContain(section.label,);
    }

    const newSections = await db.selectFrom("chat_sections",).select("id",)
      .where("chat_id", "=", newChatId,).execute();

    expect(newSections.length,).toBe(2,);

    await db.destroy();
  });
});

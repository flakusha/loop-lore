import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertLocations,
  insertLocationStates,
  insertMessages,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { buildMediaTemplateContext, loadMediaTemplateContext, } from "./context";

describe("buildMediaTemplateContext", () => {
  test("normalizes a chat snapshot into the canonical context", () => {
    const ctx = buildMediaTemplateContext({
      charName: " Iria ",
      charDescription: " an elf ",
      userName: " Flak ",
      userDescription: " the operator ",
      sceneSummary: " a tavern ",
      messages: [
        { speaker: "Flak", role: "user", content: " hello ", },
        { speaker: "Iria", role: "assistant", content: " welcome ", },
      ],
      negativePrompt: " blur ",
      charPrefix: " [char] ",
      extra: { mood: "calm", },
    },);

    expect(ctx,).toEqual({
      charName: "Iria",
      charDescription: "an elf",
      userName: "Flak",
      userDescription: "the operator",
      lastMessage: "welcome",
      sceneSummary: "a tavern",
      chatHistory: "Flak: hello\nIria: welcome",
      negativePrompt: "blur",
      charPrefix: "[char]",
      extra: { mood: "calm", },
    },);
  });

  test("falls back to role-based speaker names and drops blank messages", () => {
    const ctx = buildMediaTemplateContext({
      userName: "Flak",
      charName: "Iria",
      messages: [
        { role: "user", content: "hi", },
        { role: "assistant", content: "   ", },
        { role: "character", content: "look", },
      ],
    },);

    expect(ctx.chatHistory,).toBe("Flak: hi\nIria: look",);
    expect(ctx.lastMessage,).toBe("look",);
  });

  test("defaults names and optional fields when the snapshot is empty", () => {
    const ctx = buildMediaTemplateContext();

    expect(ctx,).toEqual({
      charName: "Character",
      charDescription: "",
      userName: "User",
      userDescription: "",
      lastMessage: "",
      sceneSummary: "",
      chatHistory: "",
    },);

    expect(ctx.negativePrompt,).toBeUndefined();
  });
});

describe("loadMediaTemplateContext", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    ({ db, } = await createTestDb());
  },);

  afterEach(async () => {
    await db.destroy();
  },);

  test("maps a real chat row onto the template context", async () => {
    const userId = await insertUsers(db, "flak", "Flak",);
    const userActor = await insertActors(db, "Flak", { user_id: userId, },);
    const charId = await insertActors(db, "Iria", { description: "an elf ranger", },);
    const worldId = await insertWorlds(db, userId, "Aetheria",);
    const locationId = await insertLocations(db, worldId, "The Gilded Tankard", { description: "a noisy tavern", },);
    await insertLocationStates(db, locationId, worldId, {
      time_of_day: "night",
      weather: "rain",
      atmosphere: "tense",
    },);

    const chatId = await insertChats(db, "Tavern night", userId, {
      world_id: worldId,
      current_location_id: locationId,
    },);

    await insertMessages(db, chatId, userActor, "user", "Who is there?", { created_at: "2026-01-01T00:00:01Z", },);
    await insertMessages(db, chatId, charId, "assistant", "The door creaks open.", {
      created_at: "2026-01-01T00:00:02Z",
    },);

    const ctx = await loadMediaTemplateContext(db, chatId, { userId, },);

    expect(ctx.charName,).toBe("Iria",);
    expect(ctx.charDescription,).toBe("an elf ranger",);
    expect(ctx.userName,).toBe("Flak",);
    expect(ctx.lastMessage,).toBe("The door creaks open.",);
    expect(ctx.sceneSummary,).toBe(
      "The Gilded Tankard. a noisy tavern. Time: night. Weather: rain. Atmosphere: tense",
    );

    expect(ctx.chatHistory,).toBe("Flak: Who is there?\nIria: The door creaks open.",);
  });

  test("keeps only the newest messages and falls back to the chat name", async () => {
    const userId = await insertUsers(db, "flak", "Flak",);
    const charId = await insertActors(db, "Iria",);
    const chatId = await insertChats(db, "Quiet room", userId,);
    for (let i = 0; i < 3; i += 1) {
      await insertMessages(db, chatId, charId, "assistant", `line ${i}`, {
        created_at: `2026-01-01T00:00:0${i}Z`,
      },);
    }

    const ctx = await loadMediaTemplateContext(db, chatId, { historyLimit: 2, },);

    expect(ctx.chatHistory,).toBe("Iria: line 1\nIria: line 2",);
    expect(ctx.lastMessage,).toBe("line 2",);
    expect(ctx.sceneSummary,).toBe("Quiet room",);
    expect(ctx.userName,).toBe("User",);
  });

  test("returns the empty context for an unknown chat", async () => {
    const ctx = await loadMediaTemplateContext(db, "missing-chat",);

    expect(ctx.charName,).toBe("Character",);
    expect(ctx.chatHistory,).toBe("",);
  });
});

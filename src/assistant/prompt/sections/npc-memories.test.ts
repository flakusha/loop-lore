// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Tests for the NPC memories prompt section: privacy default-deny, caps, ordering. */
import { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { estimateTokens, } from "../../../chat/token-utils";
import { PromptSection, } from "../../../config/sections/prompt";
import type { DB, } from "../../../db/schema";
import { createLogger, } from "../../../logger";
import { createTestDb, resetTestDb, } from "../../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertNpcMemories,
  insertUsers,
  insertWorlds,
} from "../../../test-utils/insert-helpers";
import { PROMPT_SECTIONS, } from "../registry";
import type { AssembleContext, } from "../types";
import { MAX_NPC_MEMORY_ENTRIES, npcMemoriesSection, } from "./npc-memories";

createLogger({ level: "error", },);

let db: Kysely<DB>;
let sqlite: Database;

beforeAll(async () => {
  const testDb = await createTestDb();
  db = testDb.db;
  sqlite = testDb.sqlite;
},);

afterAll(async () => {
  await db.destroy();
},);

beforeEach(async () => {
  resetTestDb(sqlite,);
  await insertUsers(db, "owner", "Owner", { id: "user-owner", },);
  await insertWorlds(db, "user-owner", "Home", { id: "world-a", },);
  await insertWorlds(db, "user-owner", "Elsewhere", { id: "world-b", },);
  await insertActors(db, "Speaker", { id: "speaker", actor_type: "character", agent_type: "npc", },);
  await insertActors(db, "Peer", { id: "peer", actor_type: "character", agent_type: "npc", },);
  await insertActors(db, "Plain AI", { id: "plain-ai", actor_type: "character", agent_type: "ai", },);
  await insertActors(db, "Outsider", { id: "outsider", actor_type: "character", agent_type: "npc", },);
  await insertChats(db, "Camp", "user-owner", { id: "chat-1", world_id: "world-a", mode: "story", },);
  await insertChatParticipants(db, "chat-1", "speaker",);
  await insertChatParticipants(db, "chat-1", "peer",);
  await insertChatParticipants(db, "chat-1", "plain-ai",);
},);

function ctx(overrides: Partial<AssembleContext> = {},): AssembleContext {
  return {
    db,
    actor: { id: "speaker", },
    chat: { id: "chat-1", world_id: "world-a", current_location_id: null, mode: "story", },
    params: { actorId: "speaker", chatId: "chat-1", modelId: "test-model", },
    ...overrides,
  } as AssembleContext;
}

/** Unwrap the single system message; throws (via at) when the section was omitted. */
async function contentOf(context: AssembleContext,): Promise<string> {
  const out = await npcMemoriesSection.build(context,);
  expect(out.length,).toBe(1,);
  expect(out[0]?.role,).toBe("system",);
  return out[0]?.content as string;
}

describe("npcMemoriesSection", () => {
  test("is registered in PROMPT_SECTIONS right after memories", () => {
    const names = PROMPT_SECTIONS.map((section,) => section.name);
    expect(npcMemoriesSection.name,).toBe("npcMemories",);
    expect(names.indexOf("npcMemories",),).toBe(names.indexOf("memories",) + 1,);
    expect(npcMemoriesSection.enabled(ctx(),),).toBe(true,);
  });

  test("includes the speaker's own private and shared fresh rows without mutating them", async () => {
    await insertNpcMemories(db, "world-a", "speaker", "speaker private memory", {
      id: "m-own-private",
      shared: 0,
      importance: 80,
    },);

    await insertNpcMemories(db, "world-a", "speaker", "speaker shared memory", {
      id: "m-own-shared",
      shared: 1,
      importance: 70,
    },);

    const before = await db.selectFrom("npc_memories",).selectAll().orderBy("id",).execute();

    const content = await contentOf(ctx(),);
    expect(content,).toContain("<npc_memories>",);
    expect(content,).toContain("</npc_memories>",);
    expect(content,).toContain("- [episodic] speaker private memory",);
    expect(content,).toContain("- [episodic] speaker shared memory",);

    const after = await db.selectFrom("npc_memories",).selectAll().orderBy("id",).execute();
    expect(after,).toEqual(before,);
  });

  test("excludes foreign-world, expired, and importance-0 speaker rows", async () => {
    await insertNpcMemories(db, "world-b", "speaker", "foreign world secret", {
      id: "m-foreign",
      importance: 99,
    },);

    await insertNpcMemories(db, "world-a", "speaker", "expired secret", {
      id: "m-expired",
      importance: 99,
      expires_at: "2020-01-01T00:00:00.000Z",
    },);

    await insertNpcMemories(db, "world-a", "speaker", "faded secret", {
      id: "m-zero",
      importance: 0,
    },);

    await insertNpcMemories(db, "world-a", "speaker", "future memory", {
      id: "m-future",
      importance: 50,
      expires_at: "2099-01-01T00:00:00.000Z",
    },);

    const content = await contentOf(ctx(),);
    expect(content,).toContain("future memory",);
    expect(content,).not.toContain("foreign world secret",);
    expect(content,).not.toContain("expired secret",);
    expect(content,).not.toContain("faded secret",);
  });

  test("allows only shared rows of other present NPCs", async () => {
    await insertNpcMemories(db, "world-a", "speaker", "speaker own secret", {
      id: "m-own",
      shared: 0,
      importance: 60,
    },);

    await insertNpcMemories(db, "world-a", "peer", "peer private secret", {
      id: "m-peer-private",
      shared: 0,
      importance: 95,
    },);

    await insertNpcMemories(db, "world-a", "peer", "peer shared anecdote", {
      id: "m-peer-shared",
      shared: 1,
      importance: 50,
    },);

    await insertNpcMemories(db, "world-a", "outsider", "outsider shared anecdote", {
      id: "m-outsider",
      shared: 1,
      importance: 90,
    },);

    await insertNpcMemories(db, "world-a", "plain-ai", "plain ai shared anecdote", {
      id: "m-plain",
      shared: 1,
      importance: 90,
    },);

    const content = await contentOf(ctx(),);
    expect(content,).toContain("speaker own secret",);
    expect(content,).toContain("- [episodic] (shared by Peer) peer shared anecdote",);
    expect(content,).not.toContain("peer private secret",);
    expect(content,).not.toContain("outsider shared anecdote",);
    expect(content,).not.toContain("plain ai shared anecdote",);
  });

  test("orders entries by importance desc, then created_at desc", async () => {
    await insertNpcMemories(db, "world-a", "speaker", "low old", {
      id: "m-low",
      importance: 10,
      created_at: "2026-01-01T00:00:00.000Z",
    },);

    await insertNpcMemories(db, "world-a", "speaker", "high old", {
      id: "m-high-old",
      importance: 90,
      created_at: "2026-01-01T00:00:00.000Z",
    },);

    await insertNpcMemories(db, "world-a", "speaker", "high new", {
      id: "m-high-new",
      importance: 90,
      created_at: "2026-02-01T00:00:00.000Z",
    },);

    await insertNpcMemories(db, "world-a", "peer", "peer newest", {
      id: "m-peer",
      shared: 1,
      importance: 90,
      created_at: "2026-03-01T00:00:00.000Z",
    },);

    const content = await contentOf(ctx(),);
    const order = ["peer newest", "high new", "high old", "low old",];
    const positions = order.map((label,) => content.indexOf(label,));
    for (const position of positions) { expect(position,).toBeGreaterThanOrEqual(0,); }
    expect([...positions,].sort((a, b,) => a - b),).toEqual(positions,);
  });

  test("caps entries at MAX_NPC_MEMORY_ENTRIES", async () => {
    for (let i = 0; i < MAX_NPC_MEMORY_ENTRIES + 5; i++) {
      await insertNpcMemories(db, "world-a", "speaker", `note-${i}`, {
        id: `m-${String(i,).padStart(2, "0",)}`,
        importance: 100 - i,
      },);
    }

    const content = await contentOf(ctx(),);
    const lines = content.split("\n",).filter((line,) => line.startsWith("- ",));
    expect(lines,).toHaveLength(MAX_NPC_MEMORY_ENTRIES,);
    expect(content,).toContain("note-0",);
    expect(content,).toContain(`note-${MAX_NPC_MEMORY_ENTRIES - 1}`,);
    expect(content,).not.toContain(`note-${MAX_NPC_MEMORY_ENTRIES}`,);
  });

  test("enforces the memory token budget on rendered lines", async () => {
    const long = "x".repeat(400,);
    for (let i = 0; i < 4; i++) {
      await insertNpcMemories(db, "world-a", "speaker", `${long} #${i}`, {
        id: `m-token-${i}`,
        importance: 90 - i,
      },);
    }

    const content = await contentOf(ctx({
      config: { prompt: new PromptSection({ memoryTokenBudget: 128, },), } as AssembleContext["config"],
    },),);

    const lines = content.split("\n",).filter((line,) => line.startsWith("- ",));
    const total = lines.reduce((sum, line,) => sum + estimateTokens(line,), 0,);

    expect(lines,).toHaveLength(1,);
    expect(total,).toBeLessThanOrEqual(128,);
    expect(content,).toContain("#0",);
  });

  test("omits the section when no eligible rows exist", async () => {
    expect(await npcMemoriesSection.build(ctx(),),).toEqual([],);
  });

  test("omits the section when all rows are excluded by privacy or freshness", async () => {
    await insertNpcMemories(db, "world-a", "peer", "peer private secret", {
      id: "m-private",
      shared: 0,
      importance: 90,
    },);

    await insertNpcMemories(db, "world-a", "speaker", "expired secret", {
      id: "m-expired",
      importance: 90,
      expires_at: "2020-01-01T00:00:00.000Z",
    },);

    await insertNpcMemories(db, "world-b", "speaker", "foreign secret", {
      id: "m-foreign",
      importance: 90,
    },);

    await insertNpcMemories(db, "world-a", "speaker", "faded secret", {
      id: "m-faded",
      importance: 0,
    },);

    expect(await npcMemoriesSection.build(ctx(),),).toEqual([],);
  });

  test("omits the section for worldless chats and spoiler-free assembly", async () => {
    await insertNpcMemories(db, "world-a", "speaker", "speaker memory", {
      id: "m-own",
      importance: 50,
    },);

    expect(
      await npcMemoriesSection.build(ctx({
        chat: { id: "chat-1", world_id: null, current_location_id: null, mode: "story", },
      },),),
    ).toEqual([],);

    expect(
      await npcMemoriesSection.build(ctx({
        params: { actorId: "speaker", chatId: "chat-1", modelId: "test-model", spoilerFree: true, },
      },),),
    ).toEqual([],);
  });
});

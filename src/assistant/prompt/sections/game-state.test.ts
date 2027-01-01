// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Tests for the game-state prompt section. */
import { Value, } from "@sinclair/typebox/value";
import { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { extractAndStore, } from "../../../game-state";
import { createLogger, } from "../../../logger";
import { createTestDb, resetTestDb, } from "../../../test-utils/create-test-db";
import {
  insertChats,
  insertGameStates,
  insertLocations,
  insertUsers,
  insertWorlds,
} from "../../../test-utils/insert-helpers";
import { GameStateSchema, } from "../../../validation/schemas/world-state";
import type { AssembleContext, } from "../types";
import { gameStateSection, } from "./game-state";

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
  await insertWorlds(db, "user-owner", "game-state-prompt-world", { id: "gs-prompt-world", },);
  await insertLocations(db, "gs-prompt-world", "loc-a", { id: "loc-a", },);
  await insertLocations(db, "gs-prompt-world", "loc-b", { id: "loc-b", },);
  // game_states.chat_id → chats.id (FK enforced), so seed chat-1 first.
  await insertChats(db, "Chat", "user-owner", { id: "chat-1", },);
},);

function ctx(): AssembleContext {
  return {
    db,
    chat: { id: "chat-1", },
  } as AssembleContext;
}

const STATE = JSON.stringify({
  grid: { width: 10, height: 8, },
  entities: [
    { id: "pc", name: "Aria", kind: "pc", x: 2, y: 3, },
    { id: "gob1", name: "Goblin", kind: "enemy", x: 7, y: 5, },
  ],
  caption: "Goblin blocks the east corridor",
},);

describe("gameStateSection", () => {
  test("always enabled", () => {
    expect(gameStateSection.enabled(ctx(),),).toBe(true,);
  });

  test("renders instruction only when no state exists", async () => {
    const out = await gameStateSection.build(ctx(),);
    expect(out.length,).toBe(1,);
    expect(out[0]?.role,).toBe("system",);
    const content = out[0]?.content as string;
    expect(content,).toContain("game-state",);
    expect(content,).toContain('"grid":{"width":10,"height":8}',);
    expect(content,).not.toContain('"grid":{"w":10,"h":8}',);
    expect(content,).toContain("pc|npc|enemy|object",);
    expect(content,).not.toContain("Current tracked state:",);
  });

  test("includes latest snapshot summary when rows exist", async () => {
    await insertGameStates(db, "chat-1", {
      id: "gs-old",
      state: JSON.stringify({ grid: { width: 5, height: 5, }, entities: [], },),
      created_at: "2026-01-01T00:00:00Z",
    },);

    await insertGameStates(db, "chat-1", {
      id: "gs-new",
      state: STATE,
      created_at: "2026-01-02T00:00:00Z",
    },);

    const out = await gameStateSection.build(ctx(),);
    const content = out[0]?.content as string;
    expect(content,).toContain("Current tracked state:",);
    expect(content,).toContain("Grid: 10x8.",);
    expect(content,).toContain("pc (Aria, pc) at (2,3)",);
    expect(content,).toContain("gob1 (Goblin, enemy) at (7,5)",);
    // Computed analysis (latest vs previous row): both entities are new,
    // nothing moved, and the stored caption is surfaced.
    expect(content,).toContain("Added: gob1, pc.",);
    expect(content,).toContain("Caption: Goblin blocks the east corridor",);
    expect(content,).not.toContain("Moved gob1",);
    expect(content,).not.toContain("moved gob1 from (6,5) to (7,5)",);
    expect(content,).not.toContain("Grid: 5x5.",);
  });

  test("renders computed movements instead of a stored analysis string", async () => {
    await insertGameStates(db, "chat-1", {
      id: "gs-move-old",
      state: JSON.stringify({
        grid: { width: 10, height: 8, },
        entities: [{ id: "gob1", name: "Goblin", kind: "enemy", x: 6, y: 5, },],
      },),
      created_at: "2026-01-01T00:00:00Z",
    },);

    await insertGameStates(db, "chat-1", {
      id: "gs-move-new",
      state: JSON.stringify({
        grid: { width: 10, height: 8, },
        entities: [{ id: "gob1", name: "Goblin", kind: "enemy", x: 7, y: 5, },],
      },),
      created_at: "2026-01-02T00:00:00Z",
    },);

    const out = await gameStateSection.build(ctx(),);
    const content = out[0]?.content as string;
    expect(content,).toContain("gob1 moved from (6,5) to (7,5).",);
    expect(content,).not.toContain("Added:",);
  });

  test("instruction and summary agree on the width/height grid keys", async () => {
    await insertGameStates(db, "chat-1", {
      id: "gs-width",
      state: JSON.stringify({ grid: { width: 10, height: 8, }, entities: [], },),
      created_at: "2026-01-02T00:00:00Z",
    },);

    const out = await gameStateSection.build(ctx(),);
    const content = out[0]?.content as string;
    expect(content,).toContain('"grid":{"width":10,"height":8}',);
    expect(content,).toContain("{width, height}",);
    expect(content,).toContain("Grid: 10x8.",);
  });

  test("omits the snapshot summary when the stored row is malformed", async () => {
    await insertGameStates(db, "chat-1", { id: "gs-bad", state: "{not json", },);
    const out = await gameStateSection.build(ctx(),);
    const content = out[0]?.content as string;
    // No readable snapshot exists, so only the emission instruction renders.
    expect(content,).toContain("game-state",);
    expect(content,).not.toContain("Current tracked state:",);
    expect(content,).not.toContain("Grid:",);
  });

  test("reinjects a snapshot stored through extractAndStore", async () => {
    const content = (x: number,) =>
      [
        "```game-state",
        JSON.stringify({
          grid: { width: 10, height: 8, },
          entities: [{ id: "gob1", name: "Goblin", kind: "enemy", x, y: 5, },],
        },),
        "```",
      ].join("\n",);

    expect(await extractAndStore({ database: db, chatId: "chat-1", messageId: null, content: content(6,), },),)
      .not.toBeNull();

    expect(await extractAndStore({ database: db, chatId: "chat-1", messageId: null, content: content(7,), },),)
      .not.toBeNull();

    const rows = await db
      .selectFrom("game_states",)
      .select("state",)
      .where("chat_id", "=", "chat-1",)
      .execute();

    expect(rows,).toHaveLength(2,);
    for (const row of rows) {
      expect(Value.Check(GameStateSchema, JSON.parse(row.state,),),).toBe(true,);
    }

    const out = await gameStateSection.build(ctx(),);
    const text = out[0]?.content as string;
    expect(text,).toContain('"grid":{"width":10,"height":8}',);
    expect(text,).toContain("Grid: 10x8.",);
    expect(text,).toContain("gob1 moved from (6,5) to (7,5).",);
  });
});

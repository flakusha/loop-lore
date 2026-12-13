// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import { MessageRole, } from "../db/enums-core/messages";
import type { DB, } from "../db/schema";
import { createTestDb, type TestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertGameStates,
  insertLocations,
  insertMessages,
  insertUsers,
  insertWorlds,
} from "../test-utils/insert-helpers";
import type { GameState, } from "./analyze";
import { extractAndStore, getGameStateHistory, getLatestGameState, } from "./service";

import { gameStateBlockSamples, resetCanvasCounters, } from "../observability/canvas-counters";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

function block(json: unknown,): string {
  return ["```game-state", JSON.stringify(json,), "```",].join("\n",);
}

function snapshot(entities: GameState["entities"],): Record<string, unknown> {
  return { grid: { width: 10, height: 10, }, entities, };
}

function entity(id: string, x: number, y: number,): GameState["entities"][number] {
  return { id, name: `entity-${id}`, kind: "npc", x, y, };
}

describe("game-state service", () => {
  let testDb: TestDb;
  let database: Kysely<DB>;
  let chatId: string;
  let actorId: string;
  let messageId: string;

  beforeAll(async () => {
    testDb = await createTestDb();
    database = testDb.db;
    const userId = await insertUsers(database, `game-state-user-${crypto.randomUUID()}`, "Game State User",);
    const worldId = crypto.randomUUID();
    await insertWorlds(database, userId, "game-state-world", { id: worldId, },);
    await insertLocations(database, worldId, "loc-a", { id: "loc-a", },);
    await insertLocations(database, worldId, "loc-b", { id: "loc-b", },);
    chatId = await insertChats(database, `game-state-chat-${crypto.randomUUID()}`, userId,);
    actorId = await insertActors(database, "Game State Narrator", {
      id: crypto.randomUUID(),
    },);

    messageId = await insertMessages(
      database,
      chatId,
      actorId,
      MessageRole.Assistant,
      "narration",
    );
  },);

  afterAll(async () => {
    await database.destroy();
  },);

  describe("extractAndStore", () => {
    it("persists the first game-state block and returns the row id", async () => {
      const content = `before\n${block(snapshot([entity("hero", 1, 2,),],),)}\nafter`;
      const id = await extractAndStore({ database, chatId, messageId, content, },);
      expect(id,).not.toBeNull();

      const row = await database
        .selectFrom("game_states",)
        .select(["chat_id", "message_id", "state",],)
        .where("id", "=", id as string,)
        .executeTakeFirstOrThrow();

      expect(row.chat_id,).toBe(chatId,);
      expect(row.message_id,).toBe(messageId,);
      expect(JSON.parse(row.state,),).toEqual(snapshot([entity("hero", 1, 2,),],),);
    });

    it("stamps snapshots with the caller-provided location", async () => {
      const userId = await insertUsers(database, `gs-stamp-${crypto.randomUUID()}`, "Stamp",);
      const locatedChatId = await insertChats(database, `gs-stamp-${crypto.randomUUID()}`, userId, {
        current_location_id: "loc-a",
      },);

      const id = await extractAndStore({
        database,
        chatId: locatedChatId,
        messageId: null,
        content: block(snapshot([entity("hero", 1, 1,),],),),
        locationId: "loc-a",
      },);

      expect(id,).not.toBeNull();
      const row = await database
        .selectFrom("game_states",)
        .select("location_id",)
        .where("id", "=", id as string,)
        .executeTakeFirstOrThrow();

      expect(row.location_id,).toBe("loc-a",);
    });

    it("keeps replay-branch snapshots isolated from the main timeline", async () => {
      const userId = await insertUsers(database, `gs-branch-${crypto.randomUUID()}`, "Branch",);
      const branchChatId = await insertChats(database, `gs-branch-${crypto.randomUUID()}`, userId,);

      const mainId = await extractAndStore({
        database,
        chatId: branchChatId,
        messageId: null,
        content: block(snapshot([entity("main", 1, 1,),],),),
      },);

      const branchSnapshotId = await extractAndStore({
        database,
        chatId: branchChatId,
        messageId: null,
        content: block(snapshot([entity("branch", 2, 2,),],),),
        branchId: "replay-a",
      },);

      expect(mainId,).not.toBeNull();
      expect(branchSnapshotId,).not.toBeNull();

      const stamped = await database
        .selectFrom("game_states",)
        .select("branch_id",)
        .where("id", "=", branchSnapshotId as string,)
        .executeTakeFirstOrThrow();

      expect(stamped.branch_id,).toBe("replay-a",);

      const onBranch = await getLatestGameState({
        database,
        chatId: branchChatId,
        branchId: "replay-a",
      },);

      expect(onBranch?.state.entities[0]?.id,).toBe("branch",);

      const unscoped = await getLatestGameState({ database, chatId: branchChatId, },);
      expect(unscoped?.state.entities[0]?.id,).toBe("branch",);

      const otherBranch = await getLatestGameState({
        database,
        chatId: branchChatId,
        branchId: "replay-b",
      },);

      expect(otherBranch,).toBeNull();

      const history = await getGameStateHistory({
        database,
        chatId: branchChatId,
        branchId: "replay-a",
      },);

      expect(history.length,).toBe(1,);
    });

    it("returns null without inserting a row for malformed JSON", async () => {
      const content = "```game-state\n{not json```";
      const before = await getGameStateHistory({ database, chatId, },);
      const id = await extractAndStore({ database, chatId, messageId, content, },);
      expect(id,).toBeNull();
      const after = await getGameStateHistory({ database, chatId, },);
      expect(after.length,).toBe(before.length,);
    });

    it("returns null when content has no game-state block", async () => {
      const id = await extractAndStore({
        database,
        chatId,
        messageId,
        content: "plain narration with no block",
      },);

      expect(id,).toBeNull();
    });

    it("counts stored and dropped blocks under allowlisted results", async () => {
      resetCanvasCounters();
      const dropped = await extractAndStore({
        database,
        chatId,
        messageId,
        content: block({ grid: { width: 0, height: 5, }, entities: [], },),
      },);

      expect(dropped,).toBeNull();
      expect(gameStateBlockSamples(),).toEqual([["stored", 0,], ["dropped", 1,],],);

      const stored = await extractAndStore({
        database,
        chatId,
        messageId,
        content: block(snapshot([entity("hero", 1, 2,),],),),
      },);

      expect(stored,).not.toBeNull();
      expect(gameStateBlockSamples(),).toEqual([["stored", 1,], ["dropped", 1,],],);

      const noBlock = await extractAndStore({ database, chatId, messageId, content: "plain narration", },);
      expect(noBlock,).toBeNull();
      expect(gameStateBlockSamples(),).toEqual([["stored", 1,], ["dropped", 1,],],);
      resetCanvasCounters();
    });

    it("returns null when the payload fails sanity checks", async () => {
      const badGrid = { grid: { width: 0, height: 5, }, entities: [], };
      expect(
        await extractAndStore({ database, chatId, messageId, content: block(badGrid,), },),
      ).toBeNull();

      const badEntities = { grid: { width: 5, height: 5, }, entities: "nope", };
      expect(
        await extractAndStore({ database, chatId, messageId, content: block(badEntities,), },),
      ).toBeNull();
    });

    it("rejects entities that fail the shared schema at the trust boundary", async () => {
      const before = await getGameStateHistory({ database, chatId, },);
      const invalid = [
        { grid: { width: 10, height: 10, }, entities: [{ id: "x", },], },
        { grid: { width: 10, height: 10, }, entities: [{ id: "x", name: "X", kind: "wizard", x: 1, y: 2, },], },
        { grid: { width: 10, height: 10, }, entities: [], items: [{ id: "k", name: "Key", },], },
      ];

      for (const payload of invalid) {
        const id = await extractAndStore({ database, chatId, messageId, content: block(payload,), },);
        expect(id,).toBeNull();
      }

      const after = await getGameStateHistory({ database, chatId, },);
      expect(after.length,).toBe(before.length,);
    });

    it("returns null without throwing for valid JSON missing the grid", async () => {
      expect(
        await extractAndStore({ database, chatId, messageId, content: block({},), },),
      ).toBeNull();
    });

    it("returns null without throwing for top-level JSON null", async () => {
      expect(
        await extractAndStore({ database, chatId, messageId, content: block(null,), },),
      ).toBeNull();
    });

    it("returns null when an entity fails schema validation", async () => {
      const before = await getGameStateHistory({ database, chatId, },);
      const badKind = {
        grid: { width: 10, height: 10, },
        entities: [{ id: "hero", name: "entity-hero", kind: "dragon", x: 1, y: 1, },],
      };

      expect(
        await extractAndStore({ database, chatId, messageId, content: block(badKind,), },),
      ).toBeNull();

      const badCoords = {
        grid: { width: 10, height: 10, },
        entities: [{ id: "hero", name: "entity-hero", kind: "npc", x: 1.5, y: 1, },],
      };

      expect(
        await extractAndStore({ database, chatId, messageId, content: block(badCoords,), },),
      ).toBeNull();

      const after = await getGameStateHistory({ database, chatId, },);
      expect(after.length,).toBe(before.length,);
    });

    it("returns null when an item fails schema validation", async () => {
      const badItem = {
        grid: { width: 10, height: 10, },
        entities: [entity("hero", 1, 1,),],
        items: [{ id: "key", },],
      };

      expect(
        await extractAndStore({ database, chatId, messageId, content: block(badItem,), },),
      ).toBeNull();
    });

    it("persists valid items alongside entities", async () => {
      const item = { id: "key", name: "Brass key", x: 4, y: 1, };
      const id = await extractAndStore({
        database,
        chatId,
        messageId,
        content: block({ ...snapshot([entity("hero", 1, 1,),],), items: [item,], },),
      },);

      expect(id,).not.toBeNull();
      const row = await database
        .selectFrom("game_states",)
        .select("state",)
        .where("id", "=", id as string,)
        .executeTakeFirstOrThrow();

      expect(JSON.parse(row.state,),).toEqual({ ...snapshot([entity("hero", 1, 1,),],), items: [item,], },);
    });
  });

  describe("getLatestGameState", () => {
    it("returns null when the chat has no rows", async () => {
      const emptyUserId = await insertUsers(database, `gs-empty-${crypto.randomUUID()}`, "Empty",);
      const emptyChatId = await insertChats(database, `gs-empty-${crypto.randomUUID()}`, emptyUserId,);
      expect(await getLatestGameState({ database, chatId: emptyChatId, },),).toBeNull();
    });

    it("returns the latest state with first-state analysis on a single row", async () => {
      const userId = await insertUsers(database, `gs-single-${crypto.randomUUID()}`, "Single",);
      const singleChatId = await insertChats(database, `gs-single-${crypto.randomUUID()}`, userId,);
      await extractAndStore({
        database,
        chatId: singleChatId,
        messageId: null,
        content: block(snapshot([entity("hero", 1, 1,),],),),
      },);

      const latest = await getLatestGameState({ database, chatId: singleChatId, },);
      expect(latest,).not.toBeNull();
      expect(latest?.analysis,).toEqual({
        movements: [],
        added: ["hero",],
        removed: [],
      },);
    });

    it("ignores snapshots from a previous location but keeps history", async () => {
      const userId = await insertUsers(database, `gs-loc-${crypto.randomUUID()}`, "Located",);
      const locatedChatId = await insertChats(database, `gs-loc-${crypto.randomUUID()}`, userId, {
        current_location_id: "loc-a",
      },);

      const oldId = await insertGameStates(database, locatedChatId, {
        state: JSON.stringify(snapshot([entity("hero", 1, 1,),],),),
        location_id: "loc-a",
      },);

      const before = await getLatestGameState({ database, chatId: locatedChatId, locationId: "loc-a", },);
      expect(before?.state.entities,).toEqual([entity("hero", 1, 1,),],);

      expect(await getLatestGameState({ database, chatId: locatedChatId, locationId: "loc-b", },),).toBeNull();
      expect((await getGameStateHistory({ database, chatId: locatedChatId, },)).map((r,) => r.id),).toContain(oldId,);

      await insertGameStates(database, locatedChatId, {
        state: JSON.stringify(snapshot([entity("hero", 9, 9,),],),),
        location_id: "loc-b",
      },);

      const latest = await getLatestGameState({ database, chatId: locatedChatId, locationId: "loc-b", },);
      expect(latest?.state.entities,).toEqual([entity("hero", 9, 9,),],);
      expect(latest?.analysis?.added,).toEqual(["hero",],);
    });

    it("keeps legacy NULL-location snapshots chat-wide but not for a scoped location", async () => {
      const userId = await insertUsers(database, `gs-null-${crypto.randomUUID()}`, "Null",);
      const chatIdLegacy = await insertChats(database, `gs-null-${crypto.randomUUID()}`, userId,);
      await insertGameStates(database, chatIdLegacy, {
        state: JSON.stringify(snapshot([entity("hero", 4, 4,),],),),
      },);

      // Unscoped lookup is chat-wide: legacy rows are still visible.
      expect((await getLatestGameState({ database, chatId: chatIdLegacy, },))?.state.entities,)
        .toEqual([entity("hero", 4, 4,),],);

      // Scoped lookup: a NULL-location row is unknown-location history, not
      // the current location's state, so it must not leak after a move.
      expect(await getLatestGameState({ database, chatId: chatIdLegacy, locationId: "loc-a", },),)
        .toBeNull();
    });

    it("a location-scoped row wins over an equally recent legacy NULL-location row", async () => {
      const userId = await insertUsers(database, `gs-mix-${crypto.randomUUID()}`, "Mixed",);
      const mixedChatId = await insertChats(database, `gs-mix-${crypto.randomUUID()}`, userId, {
        current_location_id: "loc-a",
      },);

      await insertGameStates(database, mixedChatId, {
        state: JSON.stringify(snapshot([entity("legacy", 1, 1,),],),),
      },);

      await insertGameStates(database, mixedChatId, {
        state: JSON.stringify(snapshot([entity("scoped", 2, 2,),],),),
        location_id: "loc-a",
      },);

      const latest = await getLatestGameState({ database, chatId: mixedChatId, locationId: "loc-a", },);
      expect(latest?.state.entities,).toEqual([entity("scoped", 2, 2,),],);
    });

    it("degrades a legacy invalid row to null instead of a 5xx response", async () => {
      const userId = await insertUsers(database, `gs-legacy-${crypto.randomUUID()}`, "Legacy",);
      const legacyChatId = await insertChats(database, `gs-legacy-${crypto.randomUUID()}`, userId,);
      await insertGameStates(database, legacyChatId, {
        state: JSON.stringify({ grid: { width: 10, height: 10, }, entities: [{ id: "x", },], },),
      },);

      expect(await getLatestGameState({ database, chatId: legacyChatId, },),).toBeNull();
    });

    it("serves the latest state when only the previous row is corrupt", async () => {
      const userId = await insertUsers(database, `gs-prev-${crypto.randomUUID()}`, "Prev",);
      const prevChatId = await insertChats(database, `gs-prev-${crypto.randomUUID()}`, userId,);
      await insertGameStates(database, prevChatId, {
        state: JSON.stringify({ grid: { width: 10, height: 10, }, entities: [{ id: "x", },], },),
      },);

      await insertGameStates(database, prevChatId, {
        state: JSON.stringify(snapshot([entity("hero", 3, 3,),],),),
      },);

      const latest = await getLatestGameState({ database, chatId: prevChatId, },);
      expect(latest?.state.entities,).toEqual([entity("hero", 3, 3,),],);
      // The corrupt predecessor is ignored, so the diff degrades to first-state.
      expect(latest?.analysis,).toEqual({ movements: [], added: ["hero",], removed: [], },);
    });

    it("diffs the latest state against the previous row", async () => {
      const userId = await insertUsers(database, `gs-diff-${crypto.randomUUID()}`, "Diff",);
      const diffChatId = await insertChats(database, `gs-diff-${crypto.randomUUID()}`, userId,);
      await extractAndStore({
        database,
        chatId: diffChatId,
        messageId: null,
        content: block(snapshot([entity("hero", 1, 1,), entity("orc", 5, 5,),],),),
      },);

      await extractAndStore({
        database,
        chatId: diffChatId,
        messageId: null,
        content: block(snapshot([entity("hero", 3, 4,),],),),
      },);

      const latest = await getLatestGameState({ database, chatId: diffChatId, },);
      expect(JSON.parse(JSON.stringify(latest?.state,),),).toEqual(snapshot([entity("hero", 3, 4,),],),);
      expect(latest?.analysis,).toEqual({
        movements: [{ entityId: "hero", from: { x: 1, y: 1, }, to: { x: 3, y: 4, }, },],
        added: [],
        removed: ["orc",],
      },);
    });
  });

  describe("getGameStateHistory", () => {
    it("returns rows newest-first and honors the limit", async () => {
      const userId = await insertUsers(database, `gs-hist-${crypto.randomUUID()}`, "Hist",);
      const histChatId = await insertChats(database, `gs-hist-${crypto.randomUUID()}`, userId,);
      const oldest = await extractAndStore({
        database,
        chatId: histChatId,
        messageId: null,
        content: block(snapshot([entity("hero", 0, 0,),],),),
      },);

      const middle = await extractAndStore({
        database,
        chatId: histChatId,
        messageId: null,
        content: block(snapshot([entity("hero", 1, 0,),],),),
      },);

      const newest = await extractAndStore({
        database,
        chatId: histChatId,
        messageId: null,
        content: block(snapshot([entity("hero", 2, 0,),],),),
      },);

      if (!oldest || !middle || !newest) { throw new Error("insert failed",); }

      const all = await getGameStateHistory({ database, chatId: histChatId, },);
      expect(all.map((r,) => r.id),).toEqual([newest, middle, oldest,],);

      const limited = await getGameStateHistory({ database, chatId: histChatId, limit: 2, },);
      expect(limited.map((r,) => r.id),).toEqual([newest, middle,],);

      for (const row of all) {
        expect(typeof row.createdAt,).toBe("string",);
        expect(row.messageId,).toBeNull();
      }
    });
  });

  describe("location scoping", () => {
    it("stores location_id and scopes the latest-row lookup by location", async () => {
      const userId = await insertUsers(database, `gs-loc-${crypto.randomUUID()}`, "Loc",);
      const locChatId = await insertChats(database, `gs-loc-${crypto.randomUUID()}`, userId,);

      const chatWide = await extractAndStore({
        database,
        chatId: locChatId,
        messageId: null,
        content: block(snapshot([entity("hero", 0, 0,),],),),
      },);

      expect(chatWide,).not.toBeNull();

      const scoped = await extractAndStore({
        database,
        chatId: locChatId,
        messageId: null,
        locationId: "loc-a",
        content: block(snapshot([entity("hero", 9, 9,),],),),
      },);

      expect(scoped,).not.toBeNull();

      const stored = await database
        .selectFrom("game_states",)
        .select("location_id",)
        .where("id", "=", scoped as string,)
        .executeTakeFirstOrThrow();

      expect(stored.location_id,).toBe("loc-a",);

      // Unscoped lookup stays chat-wide: the newest row overall wins.
      const latest = await getLatestGameState({ database, chatId: locChatId, },);
      expect(JSON.parse(JSON.stringify(latest?.state,),),).toEqual(snapshot([entity("hero", 9, 9,),],),);

      // Scoped lookup sees only its own location rows.
      const atA = await getLatestGameState({ database, chatId: locChatId, locationId: "loc-a", },);
      expect(JSON.parse(JSON.stringify(atA?.state,),),).toEqual(snapshot([entity("hero", 9, 9,),],),);

      // Rows from other locations and legacy NULL-location rows never win a
      // scoped view: a location change must not leak a stale grid.
      const atB = await getLatestGameState({ database, chatId: locChatId, locationId: "loc-b", },);
      expect(atB,).toBeNull();
    });

    it("does not serve a legacy NULL-location snapshot after the chat moves to a known location", async () => {
      const userId = await insertUsers(database, `gs-null-move-${crypto.randomUUID()}`, "NullMove",);
      const chatIdLegacyMove = await insertChats(database, `gs-null-move-${crypto.randomUUID()}`, userId,);

      const oldId = await insertGameStates(database, chatIdLegacyMove, {
        state: JSON.stringify(snapshot([entity("hero", 3, 3,),],),),
      },);

      // Chat is now at loc-a: the legacy NULL-location row must not leak.
      expect(await getLatestGameState({ database, chatId: chatIdLegacyMove, locationId: "loc-a", },),)
        .toBeNull();

      // History remains queryable regardless of location scope.
      expect((await getGameStateHistory({ database, chatId: chatIdLegacyMove, },)).map((row,) => row.id),)
        .toContain(oldId,);
    });
  });
});

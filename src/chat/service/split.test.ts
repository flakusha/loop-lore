/**
 * Tests for party split / reunion (C7 Phase 3 — group-chat VN party migration).
 *
 * Resource contract (parallel-safe):
 * - Each test owns a FRESH in-memory SQLite DB (`createTestDb` in
 *   beforeEach) — `:memory:` handles are per-instance, never a shared
 *   file, so concurrent runners cannot collide.
 * - Teardown is deterministic: `destroyTestDb` runs in `afterEach`, which
 *   Bun executes even when an assertion throws, so a failed test cannot
 *   leak an open handle into the next one.
 * - No ordering dependence: every test seeds its own actors, world,
 *   locations and source chat in `beforeEach`; the source chat id is
 *   per-test, so the branch chats one test splits are invisible to the
 *   others and no test reads rows another test created.
 * - No process globals are set: this file never calls `setTestDatabase`,
 *   never registers a provider, opens a port or writes a file.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { ChatParticipantRole, MessageRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import {
  createTestDb,
  destroyTestDb,
  type TestDb,
} from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { reuniteChats, splitParty, } from "./split";
import { validateBranchSpecs, } from "./split-validate";

describe("party split / reunion (C7 Phase 3)", () => {
  let fixture: TestDb | undefined;
  let db: Kysely<DB>;
  let ownerId: string;
  let heroId: string;
  let rogueId: string;
  let mageId: string;
  let srcChatId: string;
  const missingChatId = "missing-chat";

  beforeEach(async () => {
    createLogger({ level: "error", },);
    fixture = await createTestDb();
    db = fixture.db;

    ownerId = crypto.randomUUID();
    heroId = crypto.randomUUID();
    rogueId = crypto.randomUUID();
    mageId = crypto.randomUUID();

    await insertUsers(db, `owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
    await insertActors(db, "Owner", { id: ownerId, user_id: ownerId, owner_id: ownerId, } as never,);
    await insertActors(db, "Hero", { id: heroId, user_id: ownerId, owner_id: ownerId, } as never,);
    await insertActors(db, "Rogue", { id: rogueId, user_id: ownerId, owner_id: ownerId, } as never,);
    await insertActors(db, "Mage", { id: mageId, user_id: ownerId, owner_id: ownerId, } as never,);
    // narrator actor resolved by injectNarration (actor_type + agent_type 'narrator')
    await insertActors(
      db,
      "Narrator",
      {
        id: crypto.randomUUID(),
        user_id: ownerId,
        owner_id: ownerId,
        actor_type: "narrator",
        agent_type: "narrator",
      } as never,
    );

    // World + locations first — chats.world_id and branch destinations are
    // FK-checked, and splitParty validates destinations against the chat's
    // world (C7 auto-execution slice).
    const worldId = "test-world";
    await db.insertInto("worlds",).values({ id: worldId, name: "Test World", owner_id: ownerId, },).execute();
    await db.insertInto("locations",).values({ id: "forest", world_id: worldId, name: "Forest", },).execute();
    await db.insertInto("locations",).values({ id: "cave", world_id: worldId, name: "Cave", },).execute();
    await db.insertInto("locations",).values({ id: "tower", world_id: worldId, name: "Tower", },).execute();
    await db.insertInto("locations",).values({ id: "dungeon", world_id: worldId, name: "Dungeon", },)
      .execute();

    // A second world's location, for the foreign-destination rejection.
    await db.insertInto("worlds",).values({ id: "other-world", name: "Other World", owner_id: ownerId, },).execute();
    await db.insertInto("locations",).values({ id: "foreign-loc", world_id: "other-world", name: "Foreign", },)
      .execute();

    srcChatId = crypto.randomUUID();
    await insertChats(
      db,
      "Party Dungeon",
      ownerId,
      {
        id: srcChatId,
        type: "group",
        mode: "group",
        world_id: worldId,
        gm_config: JSON.stringify({ renderingOverride: "visual_novel", },),
      } as never,
    );

    await insertChatParticipants(db, srcChatId, ownerId, {
      role_in_chat: ChatParticipantRole.Owner,
    } as never,);

    await insertChatParticipants(db, srcChatId, heroId, {
      role_in_chat: ChatParticipantRole.Member,
    } as never,);

    await insertChatParticipants(db, srcChatId, rogueId, {
      role_in_chat: ChatParticipantRole.Member,
    } as never,);

    await insertChatParticipants(db, srcChatId, mageId, {
      role_in_chat: ChatParticipantRole.Member,
    } as never,);
  },);

  afterEach(async () => {
    const current = fixture;
    fixture = undefined;
    if (current) {
      await destroyTestDb(current,);
    }
  },);

  describe("validateBranchSpecs", () => {
    test("accepts specs whose locations and actors resolve", async () => {
      const result = await validateBranchSpecs(db, {
        worldId: "test-world",
        branches: [
          { locationId: "forest", actorIds: [heroId,], name: "A", },
          { locationId: "cave", actorIds: [rogueId,], name: "B", },
        ],
        chatId: srcChatId,
      },);

      expect(result,).toEqual({ ok: true, },);
    });

    test("rejects a spec whose actor is not a chat participant", async () => {
      const outsiderId = crypto.randomUUID();
      await insertActors(db, "Outsider", { id: outsiderId, user_id: ownerId, owner_id: ownerId, } as never,);

      const result = await validateBranchSpecs(db, {
        worldId: "test-world",
        branches: [
          { locationId: "forest", actorIds: [heroId,], name: "A", },
          { locationId: "cave", actorIds: [outsiderId,], name: "B", },
        ],
        chatId: srcChatId,
      },);

      expect(result,).toEqual({
        code: "bad_request",
        message: `Actors are not participants of this chat: ${outsiderId}`,
      },);
    });
  });

  describe("splitParty", () => {
    test("splits party into two branches with correct participants", async () => {
      const result = await splitParty(db, {
        chatId: srcChatId,
        actorId: ownerId,
        branches: [
          { locationId: "forest", actorIds: [heroId,], name: "Forest Team", },
          { locationId: "cave", actorIds: [rogueId, mageId,], name: "Cave Team", },
        ],
      },);

      if ("code" in result) {
        throw new Error(`Unexpected error: ${result.code} ${result.message}`,);
      }

      expect(result.ok,).toBe(true,);
      expect(result.branches,).toHaveLength(2,);
      expect(result.splitNarration,).toContain("splits",);

      const forestChat = await db
        .selectFrom("chats",)
        .select(["id", "current_location_id",],)
        .where("id", "=", result.branches[0]!.chatId,)
        .executeTakeFirst();

      expect(forestChat?.current_location_id,).toBe("forest",);
      expect(result.branches[0]!.participantCount,).toBe(1,);

      const caveChat = await db
        .selectFrom("chats",)
        .select(["id", "current_location_id",],)
        .where("id", "=", result.branches[1]!.chatId,)
        .executeTakeFirst();

      expect(caveChat?.current_location_id,).toBe("cave",);
      expect(result.branches[1]!.participantCount,).toBe(2,);
    });

    test("dedupes an actor listed twice in one branch instead of aborting", async () => {
      const result = await splitParty(db, {
        chatId: srcChatId,
        actorId: ownerId,
        branches: [
          { locationId: "forest", actorIds: [heroId, heroId,], name: "Forest Team", },
          { locationId: "cave", actorIds: [rogueId,], name: "Cave Team", },
        ],
      },);

      if ("code" in result) {
        throw new Error(`Unexpected error: ${result.code} ${result.message}`,);
      }

      expect(result.branches[0]!.participantCount,).toBe(1,);
      const rows = await db
        .selectFrom("chat_participants",)
        .select("actor_id",)
        .where("chat_id", "=", result.branches[0]!.chatId,)
        .execute();

      expect(rows,).toHaveLength(1,);
    });

    test("returns bad_request when fewer than two branches", async () => {
      const result = await splitParty(db, {
        chatId: srcChatId,
        actorId: ownerId,
        branches: [{ locationId: "forest", actorIds: [heroId,], name: "Solo", },],
      },);

      expect(result,).toEqual({
        code: "bad_request",
        message: "At least two branches are required",
      },);
    });

    test("returns not_found for missing chat", async () => {
      const result = await splitParty(db, {
        chatId: missingChatId,
        actorId: ownerId,
        branches: [
          { locationId: "a", actorIds: [heroId,], name: "A", },
          { locationId: "b", actorIds: [rogueId,], name: "B", },
        ],
      },);

      expect(result,).toEqual({
        code: "not_found",
        message: "Chat not found",
      },);
    });

    test("returns forbidden when actor is not the chat owner", async () => {
      const result = await splitParty(db, {
        chatId: srcChatId,
        actorId: heroId,
        branches: [
          { locationId: "a", actorIds: [heroId,], name: "A", },
          { locationId: "b", actorIds: [rogueId,], name: "B", },
        ],
      },);

      expect(result,).toEqual({
        code: "forbidden",
        message: "Only the chat owner can split the party",
      },);
    });

    test("returns bad_request for a location that does not exist", async () => {
      const result = await splitParty(db, {
        chatId: srcChatId,
        actorId: ownerId,
        branches: [
          { locationId: "forest", actorIds: [heroId,], name: "A", },
          { locationId: "swamp", actorIds: [rogueId,], name: "B", },
        ],
      },);

      expect(result,).toEqual({
        code: "bad_request",
        message: "Locations not found in this chat's world: swamp",
      },);
    });

    test("returns bad_request for a location belonging to another world", async () => {
      const result = await splitParty(db, {
        chatId: srcChatId,
        actorId: ownerId,
        branches: [
          { locationId: "forest", actorIds: [heroId,], name: "A", },
          { locationId: "foreign-loc", actorIds: [rogueId,], name: "B", },
        ],
      },);

      expect(result,).toEqual({
        code: "bad_request",
        message: "Locations not found in this chat's world: foreign-loc",
      },);
    });

    test("returns bad_request for an actor who is not a chat participant", async () => {
      const outsiderId = crypto.randomUUID();
      await insertActors(db, "Outsider", { id: outsiderId, user_id: ownerId, owner_id: ownerId, } as never,);

      const result = await splitParty(db, {
        chatId: srcChatId,
        actorId: ownerId,
        branches: [
          { locationId: "forest", actorIds: [heroId,], name: "A", },
          { locationId: "cave", actorIds: [outsiderId,], name: "B", },
        ],
      },);

      expect(result,).toEqual({
        code: "bad_request",
        message: `Actors are not participants of this chat: ${outsiderId}`,
      },);
    });

    test("returns bad_request for a branch with no actors", async () => {
      const result = await splitParty(db, {
        chatId: srcChatId,
        actorId: ownerId,
        branches: [
          { locationId: "forest", actorIds: [heroId,], name: "A", },
          { locationId: "cave", actorIds: [], name: "B", },
        ],
      },);

      expect(result,).toEqual({
        code: "bad_request",
        message: "Branch 2 (B) has no actors",
      },);
    });

    test("returns bad_request when the chat has no world", async () => {
      const worldlessChatId = crypto.randomUUID();
      await insertChats(db, "Worldless", ownerId, { id: worldlessChatId, type: "group", mode: "group", } as never,);
      await insertChatParticipants(db, worldlessChatId, ownerId, {
        role_in_chat: ChatParticipantRole.Owner,
      } as never,);

      const result = await splitParty(db, {
        chatId: worldlessChatId,
        actorId: ownerId,
        branches: [
          { locationId: "forest", actorIds: [ownerId,], name: "A", },
          { locationId: "cave", actorIds: [heroId,], name: "B", },
        ],
      },);

      expect(result,).toEqual({
        code: "bad_request",
        message: "Chat has no world assigned; branch destinations require one",
      },);
    });
  });

  describe("reuniteChats", () => {
    test("merges messages from secondary into primary and deduplicates participants", async () => {
      const splitResult = await splitParty(db, {
        chatId: srcChatId,
        actorId: ownerId,
        branches: [
          { locationId: "tower", actorIds: [heroId,], name: "Tower Team", },
          { locationId: "dungeon", actorIds: [rogueId, mageId,], name: "Dungeon Team", },
        ],
      },);

      if ("code" in splitResult) {
        throw new Error(`Split setup failed: ${splitResult.code}`,);
      }

      const primaryId = splitResult.branches[0]!.chatId;
      const secondaryId = splitResult.branches[1]!.chatId;

      await insertMessages(db, secondaryId, heroId, MessageRole.User, "We found the treasure!",);

      const primaryCountBefore = await db
        .selectFrom("messages",)
        .select("id",)
        .where("chat_id", "=", primaryId,)
        .execute();

      const result = await reuniteChats(db, {
        primaryChatId: primaryId,
        secondaryChatId: secondaryId,
        actorId: ownerId,
      },);

      if ("code" in result) {
        throw new Error(`Unexpected reunion error: ${result.code}`,);
      }

      expect(result.ok,).toBe(true,);
      // mergedMessageCount = all secondary messages (dungeon narration + user message = 2)
      expect(result.mergedMessageCount,).toBe(2,);
      expect(result.reunionNarration,).toContain("reunite",);

      // primaryBefore: tower narration (1) + dungeon narration from split (1) = 2
      // After reunion: tower + dungeon + reunion_narration + user_message_copy = 4
      // Net increase = +2 (reunion_narration + user_message_copy)
      const primaryCountAfter = await db
        .selectFrom("messages",)
        .select("id",)
        .where("chat_id", "=", primaryId,)
        .execute();

      expect(primaryCountAfter.length,).toBe(primaryCountBefore.length + 3,);
    });

    test("skips undecryptable messages (ciphertext without plaintext) on reunion", async () => {
      const splitResult = await splitParty(db, {
        chatId: srcChatId,
        actorId: ownerId,
        branches: [
          { locationId: "tower", actorIds: [heroId,], name: "Tower Team", },
          { locationId: "dungeon", actorIds: [rogueId, mageId,], name: "Dungeon Team", },
        ],
      },);

      if ("code" in splitResult) {
        throw new Error(`Split setup failed: ${splitResult.code}`,);
      }

      const primaryId = splitResult.branches[0]!.chatId;
      const secondaryId = splitResult.branches[1]!.chatId;

      // key_id belongs to the secondary chat and there is no plaintext mirror,
      // so the copied row could never be decrypted in the primary chat.
      await insertMessages(db, secondaryId, heroId, MessageRole.User, "opaque", { key_id: "test-key", } as never,);

      const result = await reuniteChats(db, {
        primaryChatId: primaryId,
        secondaryChatId: secondaryId,
        actorId: ownerId,
      },);

      if ("code" in result) {
        throw new Error(`Unexpected reunion error: ${result.code}`,);
      }

      // Only the split narration is copyable.
      expect(result.mergedMessageCount,).toBe(1,);
      const copied = await db
        .selectFrom("messages",)
        .select("id",)
        .where("chat_id", "=", primaryId,)
        .where("content", "=", "opaque",)
        .execute();

      expect(copied,).toEqual([],);
    });

    test("returns not_found when primary chat does not exist", async () => {
      const result = await reuniteChats(db, {
        primaryChatId: missingChatId,
        secondaryChatId: srcChatId,
        actorId: ownerId,
      },);

      expect(result,).toEqual({
        code: "not_found",
        message: "Primary chat not found",
      },);
    });

    test("returns forbidden when actor is not the primary chat owner", async () => {
      const result = await reuniteChats(db, {
        primaryChatId: srcChatId,
        secondaryChatId: srcChatId,
        actorId: heroId,
      },);

      expect(result,).toEqual({
        code: "forbidden",
        message: "Only the primary chat owner can initiate a reunion",
      },);
    });

    test("returns forbidden when actor is not the secondary chat owner", async () => {
      // Create a secondary chat owned by a different user
      const otherOwnerId = crypto.randomUUID();
      await insertUsers(db, `owner-${otherOwnerId}`, "Other Owner", { id: otherOwnerId, } as never,);
      await insertActors(
        db,
        "Other Owner",
        { id: otherOwnerId, user_id: otherOwnerId, owner_id: otherOwnerId, } as never,
      );

      const otherChatId = crypto.randomUUID();
      await insertChats(db, "Other Chat", otherOwnerId, { id: otherChatId, type: "group", mode: "group", } as never,);

      const result = await reuniteChats(db, {
        primaryChatId: srcChatId,
        secondaryChatId: otherChatId,
        actorId: ownerId,
      },);

      expect(result,).toEqual({
        code: "forbidden",
        message: "Only the secondary chat owner can initiate a reunion",
      },);
    });
  });
});

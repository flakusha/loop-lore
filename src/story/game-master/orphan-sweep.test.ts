// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for `sweepStaleStoryTurns`: stale `pending` story turns are
 * failed, fresh/non-pending rows are untouched, and a rerun is a no-op.
 *
 * Resource contract: each test creates its own throwaway DB via
 * `createTestDb()` and destroys it in a finally block; the sweep clock
 * is injected so staleness is deterministic.
 */
import { describe, expect, test, } from "bun:test";
import { ActorType, AgentType, ChatType, } from "../../db/enums";
import { TurnStatus, TurnType, } from "../../db/enums-story/turns";
import { createTestDb, destroyTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertStoryTurns,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { STORY_TURN_PENDING_STALE_MS, sweepStaleStoryTurns, } from "./orphan-sweep";

const NOW = new Date("2026-12-10T12:00:00.000Z",);
const STALE_AT = "2026-12-08T12:00:00.000Z";
const FRESH_AT = "2026-12-10T11:00:00.000Z";

/** Seed user + chat + actor; returns their ids. */
async function seedChatActor(
  db: Awaited<ReturnType<typeof createTestDb>>["db"],
): Promise<{ chatId: string; actorId: string }> {
  const userId = uid();
  await insertUsers(db, `user-${userId}`, "Owner", { id: userId, } as never,);
  const chatId = uid();
  await insertChats(db, "Story", userId, { id: chatId, type: ChatType.Group, },);
  const actorId = uid();
  await insertActors(db, "Luna", {
    id: actorId,
    actor_type: ActorType.Character,
    agent_type: AgentType.Ai,
  },);

  return { chatId, actorId, };
}

/** Insert one story turn with an explicit status/created_at. */
async function seedTurn(
  db: Awaited<ReturnType<typeof createTestDb>>["db"],
  chatId: string,
  actorId: string,
  status: TurnStatus,
  createdAt: string,
): Promise<string> {
  return insertStoryTurns(db, chatId, 1, actorId, TurnType.CharacterAction, "prompt", {
    status,
    created_at: createdAt,
    updated_at: createdAt,
  },);
}

/** Read a turn's status + completed_at. */
async function readTurn(
  db: Awaited<ReturnType<typeof createTestDb>>["db"],
  turnId: string,
): Promise<{ status: string; completed_at: string | null }> {
  return db.selectFrom("story_turns",).select(["status", "completed_at",],)
    .where("id", "=", turnId,).executeTakeFirstOrThrow();
}

describe("sweepStaleStoryTurns", () => {
  test("fails only stale pending rows (fresh + non-pending untouched); rerun is a no-op", async () => {
    const fixture = await createTestDb();
    const { db, } = fixture;
    try {
      const { chatId, actorId, } = await seedChatActor(db,);
      const stalePending = await seedTurn(db, chatId, actorId, TurnStatus.Pending, STALE_AT,);
      const freshPending = await seedTurn(db, chatId, actorId, TurnStatus.Pending, FRESH_AT,);
      const staleAccepted = await seedTurn(db, chatId, actorId, TurnStatus.Accepted, STALE_AT,);
      const staleGenerating = await seedTurn(db, chatId, actorId, TurnStatus.Generating, STALE_AT,);

      const summary = await sweepStaleStoryTurns(db, { now: () => NOW, },);
      expect(summary.failed,).toBe(1,);

      expect(await readTurn(db, stalePending,),).toEqual({
        status: "failed",
        completed_at: NOW.toISOString(),
      },);

      expect(await readTurn(db, freshPending,),).toMatchObject({ status: "pending", completed_at: null, },);
      expect((await readTurn(db, staleAccepted,)).status,).toBe("accepted",);
      expect((await readTurn(db, staleGenerating,)).status,).toBe("generating",);

      // Idempotent: nothing left matches the stale-pending predicate.
      const second = await sweepStaleStoryTurns(db, { now: () => NOW, },);
      expect(second.failed,).toBe(0,);
      expect((await readTurn(db, stalePending,)).status,).toBe("failed",);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("batchSize bounds one pass; a second pass drains the rest", async () => {
    const fixture = await createTestDb();
    const { db, } = fixture;
    try {
      const { chatId, actorId, } = await seedChatActor(db,);
      const first = await seedTurn(db, chatId, actorId, TurnStatus.Pending, STALE_AT,);
      const secondTurn = await seedTurn(db, chatId, actorId, TurnStatus.Pending, STALE_AT,);

      const pass1 = await sweepStaleStoryTurns(db, { now: () => NOW, batchSize: 1, },);
      expect(pass1.failed,).toBe(1,);

      const pass2 = await sweepStaleStoryTurns(db, { now: () => NOW, batchSize: 1, },);
      expect(pass2.failed,).toBe(1,);

      expect((await readTurn(db, first,)).status,).toBe("failed",);
      expect((await readTurn(db, secondTurn,)).status,).toBe("failed",);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("default threshold is 24h: just-stale fails, at-cutoff stays pending", async () => {
    const fixture = await createTestDb();
    const { db, } = fixture;
    try {
      const { chatId, actorId, } = await seedChatActor(db,);
      const atCutoff = new Date(NOW.getTime() - STORY_TURN_PENDING_STALE_MS,).toISOString();
      const justStale = new Date(NOW.getTime() - STORY_TURN_PENDING_STALE_MS - 1000,).toISOString();
      const atCutoffTurn = await seedTurn(db, chatId, actorId, TurnStatus.Pending, atCutoff,);
      const justStaleTurn = await seedTurn(db, chatId, actorId, TurnStatus.Pending, justStale,);

      const summary = await sweepStaleStoryTurns(db, { now: () => NOW, },);
      expect(summary.failed,).toBe(1,);
      expect((await readTurn(db, justStaleTurn,)).status,).toBe("failed",);
      expect(await readTurn(db, atCutoffTurn,),).toMatchObject({ status: "pending", completed_at: null, },);
    } finally {
      await destroyTestDb(fixture,);
    }
  });
});

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/autonomy/dispatch/npc-action-events.test.ts - the npc.action event
 * recorder: rows land with world/tick/kind/actor refs, retention keeps
 * the newest 500 per world, the safe wrapper never throws, and a real
 * travel dispatch records the actions it applied.
 *
 * Resource contract: owned `:memory:` DB per test via `createTestDb()`,
 * literal ids, destroyed in `afterEach`.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertChats,
  insertLocations,
  insertTravelParties,
  insertUsers,
  insertWorlds,
  insertWorldSimulationState,
} from "../../test-utils/insert-helpers";
import type { AutonomyConfig, } from "../config";
import type { AutonomyDispatchContext, } from "../scheduler/types";
import {
  NPC_ACTION_EVENTS_RETENTION,
  recordNpcActionEvents,
  recordNpcActionEventsSafe,
} from "./npc-action-events";
import { createTravelDispatch, } from "./travel-dispatch";

let db: Kysely<DB>;

const T0 = 1_800_000_000_000;
const WORLD_ID = "world-npc-events";
const CHAT_ID = "chat-npc-events";
const LOC_A = "loc-npc-a";
const LOC_B = "loc-npc-b";
const WORLD_B_ID = "world-npc-events-b";

const CFG: AutonomyConfig = {
  preset: "organic",
  enabled: true,
  tickIntervalMs: 30_000,
  jitterRatio: 0,
  perAgentCap: null,
  perUserCap: 5,
  seed: null,
};

beforeEach(async () => {
  ({ db, } = await createTestDb());
},);

afterEach(async () => {
  await db.destroy();
},);

async function makeWorld(): Promise<void> {
  const ownerId = "user-npc-events-owner";
  await insertUsers(db, "npc-events-owner", "Owner", { id: ownerId, },);
  await insertWorlds(db, ownerId, "NPC Events World", { id: WORLD_ID, },);
  await insertChats(db, "NPC Events Chat", ownerId, { id: CHAT_ID, world_id: WORLD_ID, },);
  await insertLocations(db, WORLD_ID, "A", { id: LOC_A, },);
  await insertLocations(db, WORLD_ID, "B", { id: LOC_B, },);
}

function makeCtx(): AutonomyDispatchContext {
  return { db, worldId: WORLD_ID, chatId: CHAT_ID, nowMs: T0, cfg: CFG, rng: () => 0.5, };
}

describe("recordNpcActionEvents", () => {
  test("one tick's movement and BDI actions land as distinct kinds on the same world/tick", async () => {
    await makeWorld();

    const inserted = await recordNpcActionEvents(db, {
      worldId: WORLD_ID,
      chatId: CHAT_ID,
      tickIndex: 4,
      nowMs: T0,
      events: [
        { kind: "movement", actorRef: "npc-1", subjectRef: "npc-1", summary: "npc_arrive tick 4", },
        { kind: "bdi_reflection", actorRef: "npc-2", subjectRef: "npc-2", summary: "bdi reflection: explore", },
      ],
    },);

    expect(inserted,).toBe(2,);
    const rows = await db
      .selectFrom("npc_action_events",)
      .select(["world_id", "tick_index", "kind", "actor_ref", "summary",],)
      .where("world_id", "=", WORLD_ID,)
      .orderBy("created_at", "asc",)
      .execute();

    expect(rows.map((row,) => row.kind),).toEqual(["movement", "bdi_reflection",],);
    expect(rows.every((row,) => row.tick_index === 4 && row.world_id === WORLD_ID),).toBe(true,);
    expect(rows.map((row,) => row.actor_ref),).toEqual(["npc-1", "npc-2",],);
  });

  test("retention keeps only the newest 500 events per world", async () => {
    await makeWorld();
    const overflow = 5;
    const total = NPC_ACTION_EVENTS_RETENTION + overflow;

    await recordNpcActionEvents(db, {
      worldId: WORLD_ID,
      tickIndex: 1,
      nowMs: T0,
      events: Array.from({ length: total, }, (_, index,) => ({
        kind: "discovery" as const,
        actorRef: null,
        subjectRef: null,
        summary: `event-${index}`,
      }),),
    },);

    const rows = await db
      .selectFrom("npc_action_events",)
      .select("summary",)
      .where("world_id", "=", WORLD_ID,)
      .orderBy("created_at", "asc",)
      .execute();

    expect(rows.length,).toBe(NPC_ACTION_EVENTS_RETENTION,);
    // created_at is nowMs+index, so the five oldest summaries are pruned.
    expect(rows[0]?.summary,).toBe(`event-${overflow}`,);
    expect(rows[rows.length - 1]?.summary,).toBe(`event-${total - 1}`,);
  });

  test("interleaved batches leave exactly the 500 newest rows by the prune ordering", async () => {
    await makeWorld();

    const first = await recordNpcActionEvents(db, {
      worldId: WORLD_ID,
      tickIndex: 1,
      nowMs: T0,
      events: Array.from({ length: 300, }, (_, index,) => ({
        kind: "movement" as const,
        summary: `batch1-${index}`,
      }),),
    },);

    const second = await recordNpcActionEvents(db, {
      worldId: WORLD_ID,
      tickIndex: 2,
      nowMs: T0 + 300,
      events: Array.from({ length: 300, }, (_, index,) => ({
        kind: "movement" as const,
        summary: `batch2-${index}`,
      }),),
    },);

    expect(first,).toBe(300,);
    expect(second,).toBe(300,);

    const rows = await db
      .selectFrom("npc_action_events",)
      .select(["summary", "created_at",],)
      .where("world_id", "=", WORLD_ID,)
      .orderBy("created_at", "asc",)
      .execute();

    expect(rows.length,).toBe(NPC_ACTION_EVENTS_RETENTION,);
    // The prune orders by created_at DESC (nowMs + intra-batch index):
    // batch1 spans T0..T0+299, batch2 spans T0+300..T0+599, so the 100
    // oldest batch1 rows are the ones pruned.
    expect(rows[0]?.summary,).toBe("batch1-100",);
    expect(rows.at(-1,)?.summary,).toBe("batch2-299",);
    expect(rows.map((row,) => row.created_at),).toEqual(
      Array.from({ length: NPC_ACTION_EVENTS_RETENTION, }, (_, index,) => T0 + 100 + index,),
    );
  });

  test("pruning is scoped per world: overflowing world A leaves world B untouched", async () => {
    await makeWorld();
    const otherOwner = "user-npc-events-owner-2";
    await insertUsers(db, "npc-events-owner-2", "Owner2", { id: otherOwner, },);
    await insertWorlds(db, otherOwner, "Second World", { id: WORLD_B_ID, },);

    await recordNpcActionEvents(db, {
      worldId: WORLD_ID,
      tickIndex: 1,
      nowMs: T0,
      events: Array.from({ length: NPC_ACTION_EVENTS_RETENTION + 5, }, (_, index,) => ({
        kind: "discovery" as const,
        summary: `a-${index}`,
      }),),
    },);

    await recordNpcActionEvents(db, {
      worldId: WORLD_B_ID,
      tickIndex: 1,
      nowMs: T0,
      events: [
        { kind: "movement", summary: "b-0", },
        { kind: "movement", summary: "b-1", },
        { kind: "movement", summary: "b-2", },
      ],
    },);

    const counts = await db
      .selectFrom("npc_action_events",)
      .select(({ fn, },) => [fn.countAll<number>().as("n",), "world_id",])
      .groupBy("world_id",)
      .execute();

    expect(counts.sort((a, b,) => a.world_id.localeCompare(b.world_id,)),).toEqual([
      { world_id: WORLD_ID, n: NPC_ACTION_EVENTS_RETENTION, },
      { world_id: WORLD_B_ID, n: 3, },
    ],);

    const bRows = await db
      .selectFrom("npc_action_events",)
      .select("summary",)
      .where("world_id", "=", WORLD_B_ID,)
      .orderBy("created_at", "asc",)
      .execute();

    expect(bRows.map((row,) => row.summary),).toEqual(["b-0", "b-1", "b-2",],);
  });

  test("pruning is idempotent: an empty batch after a full table changes nothing", async () => {
    await makeWorld();
    await recordNpcActionEvents(db, {
      worldId: WORLD_ID,
      tickIndex: 1,
      nowMs: T0,
      events: Array.from({ length: NPC_ACTION_EVENTS_RETENTION + 10, }, (_, index,) => ({
        kind: "movement" as const,
        summary: `keep-${index}`,
      }),),
    },);

    const before = await db
      .selectFrom("npc_action_events",)
      .select("id",)
      .orderBy("created_at", "asc",)
      .execute();

    expect(before.length,).toBe(NPC_ACTION_EVENTS_RETENTION,);

    const inserted = await recordNpcActionEvents(db, {
      worldId: WORLD_ID,
      tickIndex: 2,
      nowMs: T0 + 1_000,
      events: [],
    },);

    expect(inserted,).toBe(0,);
    const after = await db
      .selectFrom("npc_action_events",)
      .select("id",)
      .orderBy("created_at", "asc",)
      .execute();

    expect(after,).toEqual(before,);
  });

  test("deleting a world cascades away its events; other worlds keep theirs", async () => {
    await makeWorld();
    const otherOwner = "user-npc-events-owner-2";
    await insertUsers(db, "npc-events-owner-2", "Owner2", { id: otherOwner, },);
    await insertWorlds(db, otherOwner, "Second World", { id: WORLD_B_ID, },);

    await recordNpcActionEvents(db, {
      worldId: WORLD_ID,
      tickIndex: 1,
      nowMs: T0,
      events: [{ kind: "movement", summary: "gone", },],
    },);

    await recordNpcActionEvents(db, {
      worldId: WORLD_B_ID,
      tickIndex: 1,
      nowMs: T0,
      events: [{ kind: "movement", summary: "kept", },],
    },);

    // chats and locations reference worlds without ON DELETE CASCADE, so
    // their rows must go first; npc_action_events itself cascades (064).
    await db.deleteFrom("chats",).where("world_id", "=", WORLD_ID,).execute();
    await db.deleteFrom("locations",).where("world_id", "=", WORLD_ID,).execute();
    await db.deleteFrom("worlds",).where("id", "=", WORLD_ID,).execute();

    const rows = await db
      .selectFrom("npc_action_events",)
      .select(["world_id", "summary",],)
      .execute();

    expect(rows,).toEqual([{ world_id: WORLD_B_ID, summary: "kept", },],);
  });

  test("equal created_at ties break by tick_index: the newest tick's rows win", async () => {
    await makeWorld();

    // Overlapping created_at ranges: tick2 spans T0..T0+300 (301 rows),
    // tick1 spans T0+50..T0+349 (300 rows). Levels T0..T0+49 hold only
    // tick2 rows (50); from T0+50 on the rows share created_at, so the
    // prune's secondary key tick_index DESC decides. 601 rows, prune 101:
    // the 101st dropped row lands inside a tied created_at level.
    await recordNpcActionEvents(db, {
      worldId: WORLD_ID,
      tickIndex: 2,
      nowMs: T0,
      events: Array.from({ length: 301, }, (_, index,) => ({
        kind: "movement" as const,
        summary: `tick2-${index}`,
      }),),
    },);

    await recordNpcActionEvents(db, {
      worldId: WORLD_ID,
      tickIndex: 1,
      nowMs: T0 + 50,
      events: Array.from({ length: 300, }, (_, index,) => ({
        kind: "movement" as const,
        summary: `tick1-${index}`,
      }),),
    },);

    const rows = await db
      .selectFrom("npc_action_events",)
      .select(["summary", "tick_index",],)
      .where("world_id", "=", WORLD_ID,)
      .execute();

    expect(rows.length,).toBe(NPC_ACTION_EVENTS_RETENTION,);
    // Within a tied level tick1 ranks below tick2 (tick_index DESC), so
    // the 101-row prune removes 50 exclusive tick2 rows, then 25 full tied
    // levels, then tick1's row of the 26th tied level — pinning the tie-break.
    expect(rows.filter((row,) => row.tick_index === 2).length,).toBe(226,);
    expect(rows.filter((row,) => row.tick_index === 1).length,).toBe(274,);
  });

  test("the safe wrapper reports 0 and never throws when the write fails", async () => {
    await makeWorld();

    const inserted = await recordNpcActionEventsSafe(db, {
      worldId: "world-that-does-not-exist",
      tickIndex: 1,
      nowMs: T0,
      events: [{ kind: "movement", summary: "should not land", },],
    },);

    expect(inserted,).toBe(0,);
    const rows = await db.selectFrom("npc_action_events",).select("id",).execute();
    expect(rows,).toEqual([],);
  });
});

describe("npc action recording from a real dispatch", () => {
  test("a traveling party's step is recorded as a travel event on its tick", async () => {
    await makeWorld();
    await insertWorldSimulationState(db, "2027-01-01 00:00:00", { world_id: WORLD_ID, tick_count: 1, },);
    await insertTravelParties(db, WORLD_ID, "Caravan", {
      id: "party-npc-events",
      route: JSON.stringify([LOC_A, LOC_B,],),
      route_index: 0,
      steps_per_tick: 1,
      travel_progress: 0,
      current_location_id: LOC_A,
      current_tick: -1,
      status: "traveling",
      blocked_until_tick: 0,
    },);

    const result = await createTravelDispatch().run(makeCtx(),);
    expect(result,).toEqual({ dispatched: 1, },);

    const rows = await db
      .selectFrom("npc_action_events",)
      .select(["world_id", "tick_index", "kind", "subject_ref",],)
      .where("world_id", "=", WORLD_ID,)
      .execute();

    expect(rows,).toEqual([
      { world_id: WORLD_ID, tick_index: 1, kind: "travel", subject_ref: "party-npc-events", },
    ],);
  });
});

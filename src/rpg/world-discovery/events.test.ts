// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/rpg/world-discovery/events.test.ts — tick-based log retention
 *
 * The cursor is a persisted integer, not a date. These rows pin the exact
 * cut boundary (the oldest retained tick), the current tick, and the one
 * tick that must be deleted — with literal ids so a survivor set cannot
 * pass by accident.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { resetCanvasCounters, worldEventSamples, } from "../../observability/canvas-counters";
import { createTestDb, } from "../../test-utils/create-test-db";
import { installFakeLogger, } from "../../test-utils/fake-logger";
import { insertUsers, insertWorldEventLog, insertWorlds, } from "../../test-utils/insert-helpers";
import { emitWorldEvent, pruneWorldEvents, WORLD_EVENT_RETENTION_TICKS, } from "./events";
import { discoveryDb, } from "./types";

let db: Kysely<DB>;

const OWNER = "event-prune-owner";
const WORLD = "event-prune-world";
const CURRENT_TICK = 200_000;

beforeEach(async () => {
  ({ db, } = await createTestDb());
  await insertUsers(db, OWNER, "Prune Owner", { id: OWNER, },);
  await insertWorlds(db, OWNER, "Prune World", { id: WORLD, },);
},);

afterEach(async () => {
  await db.destroy();
},);

describe("pruneWorldEvents", () => {
  test("deletes strictly older ticks, keeps the cut boundary and current tick", async () => {
    expect(WORLD_EVENT_RETENTION_TICKS,).toBe(129_600,);
    const cut = CURRENT_TICK - WORLD_EVENT_RETENTION_TICKS;
    const stale = await insertWorldEventLog(db, WORLD, "location:discovered", cut - 1, "stale",);
    const boundary = await insertWorldEventLog(db, WORLD, "location:discovered", cut, "boundary",);
    const within = await insertWorldEventLog(db, WORLD, "trade:route", cut + 1, "within",);
    const current = await insertWorldEventLog(db, WORLD, "location:discovered", CURRENT_TICK, "current",);

    const deleted = await pruneWorldEvents(discoveryDb(db,), CURRENT_TICK,);

    expect(deleted,).toBe(1,);
    const remaining = await db
      .selectFrom("world_event_log",)
      .select("id",)
      .execute();

    const survivorIds = remaining.map((row,) => row.id).sort();
    expect(survivorIds,).toEqual([boundary, within, current,].sort(),);
    expect(survivorIds,).not.toContain(stale,);
  });
});

describe("emitWorldEvent observability", () => {
  test("logs only named metadata on a real append and counts a bounded label", async () => {
    resetCanvasCounters();
    const install = installFakeLogger();
    try {
      const input = {
        worldId: WORLD,
        eventType: "location:discovered",
        subjectId: "subject-observability",
        actorId: null,
        tick: CURRENT_TICK,
        payload: { prompt: "secret prompt", credential: "secret token", },
        dedupeKey: `observability:${crypto.randomUUID()}`,
      };

      expect(await emitWorldEvent(discoveryDb(db,), input,),).toBe(true,);
      expect(await emitWorldEvent(discoveryDb(db,), input,),).toBe(false,);

      const appends = install.calls.filter((call,) => call.message === "world event appended");
      expect(appends.length,).toBe(1,);
      expect(appends[0]?.level,).toBe("info",);
      const meta = appends[0]?.args[0];
      expect(meta,).toEqual({
        worldId: WORLD,
        event_type: "location:discovered",
        subject_id: "subject-observability",
        count: 1,
      },);

      expect(Object.keys(meta as object,).sort(),).toEqual(["count", "event_type", "subject_id", "worldId",],);
      expect(JSON.stringify(install.calls,),).not.toContain("secret prompt",);
      expect(JSON.stringify(install.calls,),).not.toContain("secret token",);
      expect(worldEventSamples(),).toContainEqual(["location:discovered", 1,],);
      expect(worldEventSamples().find(([label,],) => label === "other")?.[1],).toBe(0,);
    } finally {
      install.restore();
      resetCanvasCounters();
    }
  });
});

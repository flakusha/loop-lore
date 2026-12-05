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
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, insertWorldEventLog, insertWorlds, } from "../../test-utils/insert-helpers";
import { pruneWorldEvents, WORLD_EVENT_RETENTION_TICKS, } from "./events";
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

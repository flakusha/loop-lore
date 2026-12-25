// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Failed-check consequence producer tests for interaction skill checks:
 * failure writes exactly one open row, success/blocked write nothing, and a
 * record failure never propagates (best-effort audit write).
 */
import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";

import { InteractionOutcome, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { loadOpenFailedChecks, } from "../../immersion/pending-consequences";
import { createLogger, } from "../../logger";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import type { DiceRollResult, } from "../dice/types";
import { recordFailedInteractionCheck, } from "./failed-check";

createLogger({ level: "error", },);

const params = (overrides?: { chatId?: string; actorId?: string; skill?: string },) => ({
  command: "hide",
  category: "stealth" as const,
  actorId: overrides?.actorId ?? "actor-1",
  chatId: overrides?.chatId ?? "chat-1",
  skill: overrides?.skill ?? "stealth",
  difficulty: 10,
});

const roll = (total: number,): DiceRollResult => ({
  dice: [{ sides: 20, value: 1, exploded: false, },],
  rawTotal: 1,
  modifier: total - 1,
  total,
  advantageMode: "normal",
  natural20: false,
  natural1: true,
});

describe("recordFailedInteractionCheck", () => {
  test("a failed check writes exactly one open row and the loader reads it back", async () => {
    const fixture: TestDb = await createTestDb();
    const db = fixture.db;
    try {
      await recordFailedInteractionCheck(db, {
        params: params(),
        outcome: InteractionOutcome.Failure,
        roll: roll(5,),
      },);

      const rows = await db
        .selectFrom("immersion_failed_checks",)
        .selectAll()
        .execute();

      expect(rows,).toHaveLength(1,);
      expect(rows[0]?.chat_id,).toBe("chat-1",);
      expect(rows[0]?.actor_id,).toBe("actor-1",);
      expect(rows[0]?.blocked_action,).toBe("stealth",);
      expect(rows[0]?.source,).toBe("dice",);
      expect(rows[0]?.reason,).toContain("rolled 5 vs DC 10",);
      expect(rows[0]?.resolved_at,).toBeNull();

      const open = await loadOpenFailedChecks(db, { chatId: "chat-1", actorId: "actor-1", },);
      expect(open,).toHaveLength(1,);
      expect(open[0]?.blockedAction,).toBe("stealth",);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("a successful or blocked check writes nothing", async () => {
    const fixture: TestDb = await createTestDb();
    const db = fixture.db;
    try {
      await recordFailedInteractionCheck(db, {
        params: params(),
        outcome: InteractionOutcome.Success,
        roll: roll(15,),
      },);

      await recordFailedInteractionCheck(db, {
        params: params(),
        outcome: InteractionOutcome.CriticalSuccess,
        roll: roll(20,),
      },);

      await recordFailedInteractionCheck(db, {
        params: params(),
        outcome: InteractionOutcome.Blocked,
        roll: roll(5,),
      },);

      const rows = await db
        .selectFrom("immersion_failed_checks",)
        .selectAll()
        .execute();

      expect(rows,).toEqual([],);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("a record failure never propagates", async () => {
    const fixture: TestDb = await createTestDb();
    const db: Kysely<DB> = fixture.db;
    await destroyTestDb(fixture,);

    // The table is gone with the fixture; the producer must swallow.
    await expect(recordFailedInteractionCheck(db, {
      params: params(),
      outcome: InteractionOutcome.Failure,
      roll: roll(5,),
    },),).resolves.toBeUndefined();
  });
});

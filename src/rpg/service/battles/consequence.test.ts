// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Battle failed-check consequence producer tests: a battle-sourced record
 * writes one open row the loader reads back, and a record failure never
 * propagates (best-effort audit write).
 */
import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";

import type { DB, } from "../../../db/schema";
import { loadOpenFailedChecks, } from "../../../immersion/pending-consequences";
import { createTestDb, destroyTestDb, type TestDb, } from "../../../test-utils/create-test-db";
import { recordBattleConsequence, } from "./consequence";

describe("recordBattleConsequence", () => {
  test("a battle record writes exactly one open row and the loader reads it back", async () => {
    const fixture: TestDb = await createTestDb();
    const db = fixture.db;
    try {
      await recordBattleConsequence(db, "chat-1", "actor-1", "attack", "The strike goes wide.",);

      const rows = await db
        .selectFrom("immersion_failed_checks",)
        .selectAll()
        .execute();

      expect(rows,).toHaveLength(1,);
      expect(rows[0]?.chat_id,).toBe("chat-1",);
      expect(rows[0]?.actor_id,).toBe("actor-1",);
      expect(rows[0]?.blocked_action,).toBe("attack",);
      expect(rows[0]?.source,).toBe("battle",);
      expect(rows[0]?.reason,).toBe("The strike goes wide.",);
      expect(rows[0]?.resolved_at,).toBeNull();

      const open = await loadOpenFailedChecks(db, { chatId: "chat-1", actorId: "actor-1", },);
      expect(open,).toHaveLength(1,);
      expect(open[0]?.blockedAction,).toBe("attack",);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("a record failure never propagates", async () => {
    const fixture: TestDb = await createTestDb();
    const db: Kysely<DB> = fixture.db;
    await destroyTestDb(fixture,);

    // The table is gone with the fixture; the producer must swallow.
    await expect(
      recordBattleConsequence(db, "chat-1", "actor-1", "negotiate", "Refused.",),
    ).resolves.toBeUndefined();
  });
});

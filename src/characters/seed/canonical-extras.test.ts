// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct tests for `persistTemplateCanonicalExtras`.
 *
 * `templates-rpg.test.ts` covers this through `seedCharacterTemplates`; this
 * file pins the export directly: stats + internal traits persist, re-run
 * converges, unknown aspiration enums throw.
 *
 * Resource contract: one `createTestDb()` per test (unique tmp path) with a
 * `finally` destroy, so each test passes alone and in any order.
 */
import { describe, expect, test, } from "bun:test";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { persistTemplateCanonicalExtras, } from "./canonical-extras";

describe("persistTemplateCanonicalExtras", () => {
  test("seeds stats and internal traits; re-run converges", async () => {
    const { db, } = await createTestDb();
    try {
      createLogger({ level: "error", },);
      const actorId = uid();
      await insertActors(db, "Extras Actor", { id: actorId, } as never,);
      const template = {
        name: "Extras Actor",
        description: "direct",
        stats: { str: 9, max_hp: 30, },
        internal_traits: { coping: { stress_response: "plans", }, },
      };

      await persistTemplateCanonicalExtras(db, actorId, template,);
      await persistTemplateCanonicalExtras(db, actorId, template,);

      const stats = await db.selectFrom("character_stats",).selectAll().where("actor_id", "=", actorId,).execute();
      expect(stats,).toHaveLength(1,);
      expect(stats[0]!.str,).toBe(9,);
      expect(stats[0]!.max_hp,).toBe(30,);
      const traits = await db.selectFrom("character_internal_traits",).selectAll().where("actor_id", "=", actorId,)
        .execute();

      expect(traits,).toHaveLength(1,);
    } finally {
      await db.destroy();
    }
  });

  test("throws on unknown aspiration priority", async () => {
    const { db, } = await createTestDb();
    try {
      createLogger({ level: "error", },);
      const actorId = uid();
      await insertActors(db, "Bad Actor", { id: actorId, } as never,);
      await expect(persistTemplateCanonicalExtras(db, actorId, {
        name: "Bad Actor",
        description: "direct",
        internal_traits: { aspirations: [{ goal: "G", priority: "urgent", },], },
      },),).rejects.toThrow(/unknown priority urgent/,);
    } finally {
      await db.destroy();
    }
  });
});

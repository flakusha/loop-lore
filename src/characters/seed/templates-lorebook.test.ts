// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Character-template lorebook seeding tests (TASK-lorebook-template-seeding):
 * a template `lorebook` persists to actor_lore_entries on creation only,
 * round-trips through export, and re-seed never duplicates rows.
 *
 * Resource contract (parallel-safe): every test owns its own ephemeral
 * sqlite (`createTestDb()` per test) and destroys it in `finally`.
 */
import { describe, expect, test, } from "bun:test";
import type { CharactersConfig, } from "../../config/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { exportActorLorebook, } from "../exporters/lorebook";
import { seedCharacterTemplates, } from ".";

const CONFIG: CharactersConfig = {
  enabled: true,
  templates: [
    {
      id: "tpl-lorebook-seeded",
      name: "Lorekeeper",
      description: "Template with a lorebook",
      lorebook: {
        name: "Hero Lorebook",
        entries: [
          {
            keys: ["kingdom", "realm",],
            content: "A kingdom of glass towers.",
            enabled: true,
            insertion_order: 1,
            case_sensitive: false,
            name: "Kingdom",
            priority: 5,
            id: 0,
            comment: "world primer",
            selective: false,
            constant: false,
            position: "before_char",
          },
          {
            keys: ["dragon",],
            content: "Dragons sleep under the northern ice.",
            enabled: false,
            insertion_order: 2,
            case_sensitive: true,
            name: "Dragon",
            priority: 1,
            id: 1,
            selective: true,
            constant: true,
            position: "after_char",
          },
        ],
      },
    },
  ],
};

describe("seedCharacterTemplates — lorebook", () => {
  test("seeds lorebook entries and round-trips through export", async () => {
    const { db, } = await createTestDb();
    try {
      createLogger({ level: "error", },);

      const result = await seedCharacterTemplates(db, CONFIG,);
      expect(result.created,).toBe(1,);
      expect(result.errors,).toEqual([],);

      const actor = await db.selectFrom("actors",).select("id",)
        .where("display_name", "=", "Lorekeeper",).executeTakeFirst();

      expect(actor,).toBeDefined();

      const rows = await db.selectFrom("actor_lore_entries",).select(["name", "content",],)
        .where("actor_id", "=", actor!.id,).orderBy("insertion_order",).execute();

      expect(rows.map(r => r.name),).toEqual(["Kingdom", "Dragon",],);

      const lorebook = await exportActorLorebook(db, actor!.id,);
      expect(lorebook?.entries,).toHaveLength(2,);
      expect(lorebook?.entries[0]?.keys,).toEqual(["kingdom", "realm",],);
      expect(lorebook?.entries[0]?.comment,).toBe("world primer",);
      expect(lorebook?.entries[1]?.name,).toBe("Dragon",);
      expect(lorebook?.entries[1]?.position,).toBe("after_char",);
    } finally {
      await db.destroy();
    }
  });

  test("re-seed never duplicates lorebook rows", async () => {
    const { db, } = await createTestDb();
    try {
      createLogger({ level: "error", },);

      await seedCharacterTemplates(db, CONFIG,);
      const second = await seedCharacterTemplates(db, CONFIG,);
      expect(second.created,).toBe(0,);

      const count = await db.selectFrom("actor_lore_entries",).select((eb,) => eb.fn.countAll().as("c",))
        .executeTakeFirst();

      expect(Number(count?.c ?? 0,),).toBe(2,);
    } finally {
      await db.destroy();
    }
  });
});

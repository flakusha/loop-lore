// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * World lorebook seeding tests (TASK-lorebook-template-seeding): a
 * SeedWorld `lorebook` persists to world_lore_entries on world creation
 * only, and re-seed never duplicates rows.
 *
 * Resource contract (parallel-safe): every test owns its own ephemeral
 * sqlite (`createTestDb()` per test) and destroys it in `finally`.
 */
import { describe, expect, test, } from "bun:test";
import { UserRole, } from "../db/enums";
import { getLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { seedConfiguredUsers, } from "./users";
import { seedWorlds, } from "./worlds";

const LOREBOOK = {
  name: "Glass Kingdom Lore",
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
      position: "before_char" as const,
    },
  ],
};

describe("seedWorlds — lorebook", () => {
  test("seeds lorebook entries into world_lore_entries and is idempotent", async () => {
    const { db, } = await createTestDb();
    try {
      await seedConfiguredUsers(db, {
        seeding: {
          enabled: true,
          users: [{ username: "lorekeeper", password: "pw", role: UserRole.Player, },],
        },
        auth: {
          required: true,
          registrationOpen: true,
          sessionTimeoutHours: 24,
          maxSessionsPerUser: 10,
          demoUsername: "demo",
          demoAutoSetup: false,
        },
      },);

      const owner = await db.selectFrom("users",).select("id",)
        .where("username", "=", "lorekeeper",).executeTakeFirst();

      expect(owner,).toBeDefined();
      const ownerId = owner!.id;

      const worlds = [{
        name: "Glass Kingdom",
        creator: "lorekeeper",
        lorebook: LOREBOOK,
      },];

      const byUsername = new Map([["lorekeeper", ownerId,],],);

      const created = await seedWorlds(db, worlds, byUsername, getLogger(),);
      expect(created,).toBe(1,);

      const world = await db.selectFrom("worlds",).select("id",)
        .where("name", "=", "Glass Kingdom",).executeTakeFirst();

      expect(world,).toBeDefined();

      const rows = await db.selectFrom("world_lore_entries",).select(["name", "content", "keys", "world_id",],)
        .where("world_id", "=", world!.id,).execute();

      expect(rows,).toHaveLength(1,);
      expect(rows[0]?.name,).toBe("Kingdom",);
      expect(JSON.parse(rows[0]!.keys,),).toEqual(["kingdom", "realm",],);

      const again = await seedWorlds(db, worlds, byUsername, getLogger(),);
      expect(again,).toBe(0,);
      const count = await db.selectFrom("world_lore_entries",).select((eb,) => eb.fn.countAll().as("c",))
        .where("world_id", "=", world!.id,).executeTakeFirst();

      expect(Number(count?.c ?? 0,),).toBe(1,);
    } finally {
      await db.destroy();
    }
  });
});

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Runtime item generation tests: seeded determinism, balance/drift caps,
 * world-scope rejection, and idempotent persistence.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { ItemTemplate, } from "../../config/sections/items/types";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { validateItemPower, } from "./balance";
import {
  generateAndPersistItems,
  generateItemDefinitions,
  ItemGenerationError,
  ItemTemplateNotFoundError,
  ItemTemplateWorldMismatchError,
} from "./generate";
import { createSeededRng, } from "./generation-rules";
import type { ItemState, } from "./types";

const POOL: ItemTemplate[] = [
  {
    id: "tpl-blade",
    name: "Knight Blade",
    description: "A service blade.",
    category: "weapon",
    rarity: "common",
    value: 20,
    weight: 2,
    properties: { damage: "1d8", },
  },
  {
    id: "tpl-overbuilt",
    name: "Overbuilt Relic",
    description: "Far too powerful as authored.",
    category: "weapon",
    rarity: "legendary",
    value: 500,
    weight: 4,
    properties: {
      effects: [
        { kind: "stat_delta", stat: "strength", amount: 99, },
        { kind: "stat_delta", stat: "agility", amount: 99, },
        { kind: "passive", condition: "always", payload: {}, },
      ],
      drift: { statMultipliers: { strength: 9, }, battleUses: 3, lastDriftAt: "", },
    },
  },
  {
    id: "tpl-foreign",
    name: "Foreign Charm",
    description: "Bound to another world.",
    category: "treasure",
    rarity: "rare",
    value: 80,
    weight: 0.2,
    world: "some-other-world",
    properties: { material: "jade", },
  },
  {
    id: "tpl-key",
    name: "Brass Key",
    description: "Opens one specific door.",
    category: "key_item",
    rarity: "common",
    value: 0,
    weight: 0.1,
    properties: {},
  },
];

describe("createSeededRng", () => {
  test("same seed reproduces the same sequence in [0,1)", () => {
    const a = createSeededRng("seed-1",);
    const b = createSeededRng("seed-1",);
    const seqA = [a(), a(), a(), a(),];
    const seqB = [b(), b(), b(), b(),];
    expect(seqA,).toEqual(seqB,);
    for (const value of seqA) {
      expect(value,).toBeGreaterThanOrEqual(0,);
      expect(value,).toBeLessThan(1,);
    }
  });

  test("different seeds diverge", () => {
    const a = createSeededRng("seed-1",);
    const b = createSeededRng("seed-2",);
    expect([a(), a(), a(),],).not.toEqual([b(), b(), b(),],);
  });
});

describe("generateItemDefinitions (pure)", () => {
  test("deterministic for a seed: identical name, stats, and value", () => {
    const input = { worldId: "world-a", templateId: "tpl-blade", seed: "abc-123", };
    const first = generateItemDefinitions(input, POOL,);
    const second = generateItemDefinitions(input, POOL,);
    expect(first,).toEqual(second,);
    expect(first[0]!.worldId,).toBe("world-a",);
    expect(first[0]!.name,).toContain("Knight Blade",);
    expect(first[0]!.rarity,).toBe("common",);
  });

  test("batch generation is deterministic and names stay unique within the batch", () => {
    const input = { worldId: "world-a", seed: "batch-1", count: 8, };
    const first = generateItemDefinitions(input, POOL,);
    const second = generateItemDefinitions(input, POOL,);
    expect(first,).toEqual(second,);
    expect(new Set(first.map((d,) => d.name),).size,).toBe(8,);
    for (const def of first) {
      expect(def.worldId,).toBe("world-a",);
    }
  });

  test("category filter restricts the pool", () => {
    const defs = generateItemDefinitions({ worldId: "world-a", category: "key_item", seed: "k1", }, POOL,);
    expect(defs[0]!.category,).toBe("key_item",);
    expect(defs[0]!.name,).toContain("Brass Key",);
  });

  test("balance caps: overbuilt template effects and drift are clamped to budget", () => {
    const defs = generateItemDefinitions(
      { worldId: "world-a", templateId: "tpl-overbuilt", seed: "power-1", },
      POOL,
    );

    const def = defs[0]!;
    expect(validateItemPower(def,).ok,).toBe(true,);
    const effects = def.properties.effects as { kind: string; amount?: number }[];
    expect(effects.length,).toBeLessThanOrEqual(2,);
    const statTotal = effects
      .filter((e,) => e.kind === "stat_delta")
      .reduce((sum, e,) => sum + Math.abs(e.amount ?? 0,), 0,);

    expect(statTotal,).toBeLessThanOrEqual(5,);
    const drift = def.properties.drift as { statMultipliers: Record<string, number> };
    // legendary rarity cap 0.3 tightened by weapon budget 0.15
    expect(Math.abs(drift.statMultipliers.strength ?? 0,),).toBeLessThanOrEqual(0.15,);
    expect(def.properties.driftCap,).toBe(0.15,);
  });

  test("key items gain no effects (zero-power budget)", () => {
    const defs = generateItemDefinitions({ worldId: "world-a", templateId: "tpl-key", seed: "k2", }, POOL,);
    expect(defs[0]!.properties.effects,).toBeUndefined();
    expect(validateItemPower(defs[0]!,).ok,).toBe(true,);
  });

  test("unknown templateId is rejected", () => {
    expect(() => generateItemDefinitions({ worldId: "world-a", templateId: "nope", seed: "x", }, POOL,))
      .toThrow(ItemTemplateNotFoundError,);
  });

  test("world-restricted template is rejected for another world, allowed for its own", () => {
    expect(() => generateItemDefinitions({ worldId: "world-a", templateId: "tpl-foreign", seed: "x", }, POOL,))
      .toThrow(ItemTemplateWorldMismatchError,);

    const own = generateItemDefinitions(
      { worldId: "some-other-world", templateId: "tpl-foreign", seed: "x", },
      POOL,
    );

    expect(own[0]!.worldId,).toBe("some-other-world",);
    const byName = generateItemDefinitions(
      { worldId: "world-a", worldName: "Some-Other-World", templateId: "tpl-foreign", seed: "x", },
      POOL,
    );

    expect(byName[0]!.name,).toContain("Foreign Charm",);
  });

  test("no eligible template for filters raises ItemGenerationError", () => {
    expect(() => generateItemDefinitions({ worldId: "world-a", category: "armor", seed: "x", }, POOL,))
      .toThrow(ItemGenerationError,);
  });

  test("count outside 1..20 is rejected", () => {
    expect(() => generateItemDefinitions({ worldId: "world-a", seed: "x", count: 21, }, POOL,))
      .toThrow(ItemGenerationError,);

    expect(() => generateItemDefinitions({ worldId: "world-a", seed: "x", count: 0, }, POOL,))
      .toThrow(ItemGenerationError,);
  });

  test("rarity override rescales value and affix pool", () => {
    const defs = generateItemDefinitions(
      { worldId: "world-a", templateId: "tpl-blade", rarity: "epic", seed: "r1", },
      POOL,
    );

    expect(defs[0]!.rarity,).toBe("epic",);
    expect(defs[0]!.value,).toBeGreaterThan(20,);
    expect(validateItemPower(defs[0]!,).ok,).toBe(true,);
  });
});

describe("generateAndPersistItems", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  let state: ItemState;
  let worldId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, sqlite, } = await createTestDb());
    state = { db, };
    const userId = uid();
    await insertUsers(db, `user-${userId}`, "Gen Owner", { id: userId, } as never,);
    worldId = uid();
    await insertWorlds(db, userId, "Generation World", { id: worldId, } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("persists a world-scoped definition row with generation provenance", async () => {
    const [generated,] = await generateAndPersistItems(
      state,
      { worldId, templateId: "tpl-blade", seed: "persist-1", },
      POOL,
    );

    const row = await db.selectFrom("items",).selectAll().where("id", "=", generated!.id,).executeTakeFirst();
    expect(row,).toBeDefined();
    expect(row?.world_id,).toBe(worldId,);
    expect(row?.name,).toBe(generated!.definition.name,);
    const properties = JSON.parse(row?.properties ?? "{}",) as Record<string, unknown>;
    const gen = properties.generated as { seed: string; templateId: string };
    expect(gen.seed,).toBe("persist-1",);
    expect(gen.templateId,).toBe("tpl-blade",);
  });

  test("re-running the same seed returns the same row (idempotent)", async () => {
    const input = { worldId, templateId: "tpl-blade", seed: "persist-2", };
    const first = await generateAndPersistItems(state, input, POOL,);
    const second = await generateAndPersistItems(state, input, POOL,);
    expect(second[0]!.id,).toBe(first[0]!.id,);
    const rows = await db.selectFrom("items",).select("id",).where("world_id", "=", worldId,).where(
      "name",
      "=",
      first[0]!.definition.name,
    ).execute();

    expect(rows.length,).toBe(1,);
  });

  test("missing world is rejected", async () => {
    await expect(generateAndPersistItems(state, { worldId: uid(), seed: "x", }, POOL,),)
      .rejects.toThrow(ItemGenerationError,);
  });

  test("world-restricted template is rejected at persist time", async () => {
    await expect(generateAndPersistItems(
      state,
      { worldId, templateId: "tpl-foreign", seed: "x", },
      POOL,
    ),).rejects.toThrow(ItemTemplateWorldMismatchError,);
  });

  test("a later insert failure rolls back earlier definitions in the batch", async () => {
    const template: ItemTemplate = {
      id: "tpl-batch-fail",
      name: `Batch Fail ${uid()}`,
      description: "Batch rollback fixture.",
      category: "weapon",
      rarity: "common",
      value: 5,
      weight: 0.5,
      properties: {},
    };

    const seed = `batch-fail-${uid()}`;
    const definitions = generateItemDefinitions(
      { worldId, templateId: template.id, seed, count: 2, },
      [template,],
    );

    expect(definitions.length,).toBe(2,);
    const trigger = `fail_item_insert_${uid().replaceAll("-", "_",)}`;
    sqlite.run(
      `CREATE TRIGGER "${trigger}" BEFORE INSERT ON items WHEN NEW.name = '${
        definitions[1]!.name.replaceAll("'", "''",)
      }' BEGIN SELECT RAISE(ABORT, 'later insert failed'); END`,
    );

    try {
      await expect(
        generateAndPersistItems(state, { worldId, templateId: template.id, seed, count: 2, }, [template,],),
      ).rejects.toThrow("later insert failed",);
    } finally {
      sqlite.run(`DROP TRIGGER "${trigger}"`,);
    }

    const rows = await db.selectFrom("items",)
      .select("id",)
      .where("world_id", "=", worldId,)
      .where("name", "in", definitions.map((d,) => d.name),)
      .execute();

    expect(rows.length,).toBe(0,);
  });

  test("reuses an ambient transaction handle without nesting", async () => {
    const seed = `ambient-${uid()}`;
    const generated = await db.transaction().execute(async (trx,) => {
      const txState = { db: trx, } as unknown as ItemState;
      return generateAndPersistItems(txState, { worldId, templateId: "tpl-blade", seed, }, POOL,);
    },);

    expect(generated.length,).toBe(1,);
    const row = await db.selectFrom("items",).select("id",).where("id", "=", generated[0]!.id,).executeTakeFirst();
    expect(row?.id,).toBe(generated[0]!.id,);
  });
});

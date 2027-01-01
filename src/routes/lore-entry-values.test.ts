// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Lore-entry 084 field helpers shared by the actor and world lore routes.
 *
 * Covers `revealConditionValue`, `rarityValue`,
 * `validateRevealConditionWrite` and `loreEntryConfig` on consumer-visible
 * results: normalized stored values, guard accept/reject outcomes, and the
 * exact EntityConfig shapes the actor/world callers feed into
 * `createEntityRoutes`. Pure shapes; no DB, no sockets, no tmp files.
 *
 * Resource contract: in-memory values only; every test passes alone, in
 * any order, and under the default parallel runner.
 */
import { describe, expect, it, } from "bun:test";
import { ItemRarity, } from "../db/enums";
import { loreEntryConfig, rarityValue, revealConditionValue, validateRevealConditionWrite, } from "./lore-entry-values";

describe("revealConditionValue", () => {
  it("passes strings through untouched (never double-encoded)", () => {
    expect(revealConditionValue('{"keywords":["a"]}',),).toBe('{"keywords":["a"]}',);
    expect(revealConditionValue("",),).toBe("",);
    expect(revealConditionValue("  ",),).toBe("  ",);
  });

  it("serializes objects and other JSON values", () => {
    expect(revealConditionValue({ keywords: ["a", "b",], },),).toBe('{"keywords":["a","b"]}',);
    expect(revealConditionValue(["a",],),).toBe('["a"]',);
    expect(revealConditionValue(5,),).toBe("5",);
    expect(revealConditionValue(null,),).toBe("null",);
    // mirrors JSON.stringify(undefined); the write guard short-circuits
    // undefined before the transform ever runs
    expect(revealConditionValue(undefined,),).toBeUndefined();
  });
});

describe("rarityValue", () => {
  it("keeps every canonical ItemRarity tier", () => {
    for (const tier of Object.values(ItemRarity,)) {
      expect(rarityValue(tier,),).toBe(tier,);
    }
  });

  it("falls back to common for unknown or null-ish input", () => {
    expect(rarityValue("legendary-",),).toBe("common",);
    expect(rarityValue("",),).toBe("common",);
    expect(rarityValue("  ",),).toBe("common",);
    expect(rarityValue(null,),).toBe("common",);
    expect(rarityValue(undefined,),).toBe("common",);
    expect(rarityValue(0,),).toBe("common",);
    expect(rarityValue(false,),).toBe("common",);
    expect(rarityValue({ rarity: "rare", },),).toBe("common",);
  });
});

describe("validateRevealConditionWrite", () => {
  it("accepts bodies without a revealCondition field", () => {
    expect(validateRevealConditionWrite({},),).toEqual({ ok: true, },);
    expect(validateRevealConditionWrite({ revealCondition: null, },),).toEqual({ ok: true, },);
    expect(validateRevealConditionWrite({ revealCondition: undefined, },),).toEqual({ ok: true, },);
  });

  it("treats an empty or whitespace-only string as a valid clear", () => {
    expect(validateRevealConditionWrite({ revealCondition: "", },),).toEqual({ ok: true, },);
    expect(validateRevealConditionWrite({ revealCondition: "   \n\t", },),).toEqual({ ok: true, },);
  });

  it("accepts valid string and object forms", () => {
    expect(validateRevealConditionWrite({ revealCondition: '{"keywords":["dragon"]}', },),).toEqual({ ok: true, },);
    expect(validateRevealConditionWrite({ revealCondition: '{"any":[{"event":"death"},{"keywords":["ring"]}]}', },),)
      .toEqual({ ok: true, },);

    expect(validateRevealConditionWrite({ revealCondition: { keywords: ["dragon",], }, },),).toEqual({ ok: true, },);
    expect(validateRevealConditionWrite({ revealCondition: {}, },),).toEqual({ ok: true, },);
  });

  it("rejects values that do not parse into a reveal-condition tree", () => {
    const typo = validateRevealConditionWrite({ revealCondition: "a plain typo string", },);
    expect(typo.ok,).toBe(false,);
    if (!typo.ok) {
      expect(typo.status,).toBe(400,);
      expect(typo.message,).toContain("revealCondition",);
    }

    const nonObject = validateRevealConditionWrite({ revealCondition: 5, },);
    expect(nonObject.ok,).toBe(false,);

    const badKeywords = validateRevealConditionWrite({ revealCondition: { keywords: [1, 2,], }, },);
    expect(badKeywords.ok,).toBe(false,);
    if (!badKeywords.ok) {
      expect(badKeywords.status,).toBe(400,);
      expect(badKeywords.message,).toContain("keywords",);
    }

    const badNesting = validateRevealConditionWrite({ revealCondition: { all: "not-a-list", }, },);
    expect(badNesting.ok,).toBe(false,);
  });
});

describe("loreEntryConfig", () => {
  const actorConfig = loreEntryConfig({
    parentPrefix: "actors",
    parentParam: "actorId",
    tableName: "actor_lore_entries",
    parentFk: "actor_id",
    ownershipTable: "actors",
    ownershipFkColumn: "user_id",
    extraFieldMappings: { worldId: "world_id", },
  },);

  it("wires the per-surface routing fields through", () => {
    expect(actorConfig.parentPrefix,).toBe("actors",);
    expect(actorConfig.parentParam,).toBe("actorId",);
    expect(actorConfig.tableName,).toBe("actor_lore_entries",);
    expect(actorConfig.parentFk,).toBe("actor_id",);
    expect(actorConfig.ownershipTable,).toBe("actors",);
    expect(actorConfig.ownershipFkColumn,).toBe("user_id",);
  });

  it("uses the shared lore-entry entity identity and ordering", () => {
    expect(actorConfig.entityPath,).toBe("lore-entries",);
    expect(actorConfig.entityName,).toBe("Lore entry",);
    expect(actorConfig.orderBy,).toEqual([
      { column: "sort_order", dir: "asc", },
      { column: "insertion_order", dir: "asc", },
    ],);

    expect(actorConfig.jsonFields,).toEqual(["keys", "secondary_keys", "audience_scope",],);
    expect(actorConfig.createRequired,).toEqual(["content",],);
  });

  it("maps the actor field set including the actor-only worldId column", () => {
    expect(actorConfig.fieldMappings,).toEqual({
      name: "name",
      content: "content",
      keys: "keys",
      secondaryKeys: "secondary_keys",
      selective: "selective",
      caseSensitive: "case_sensitive",
      enabled: "enabled",
      constant: "constant",
      position: "position",
      insertionOrder: "insertion_order",
      priority: "priority",
      comment: "comment",
      sortOrder: "sort_order",
      audienceScope: "audience_scope",
      worldId: "world_id",
      revealCondition: "reveal_condition",
      timelineId: "timeline_id",
      rarity: "rarity",
    },);

    expect("checkOwnership" in actorConfig,).toBe(false,);
  });

  it("omits worldId on the world surface and passes the ownership check through", () => {
    const check = async (): Promise<boolean> => true;
    const worldConfig = loreEntryConfig({
      parentPrefix: "worlds",
      parentParam: "worldId",
      tableName: "world_lore_entries",
      parentFk: "world_id",
      ownershipTable: "worlds",
      ownershipFkColumn: "owner_id",
      checkOwnership: check,
    },);

    expect(worldConfig.fieldMappings,).not.toHaveProperty("worldId",);
    expect(worldConfig.checkOwnership,).toBe(check,);
    expect(worldConfig.tableName,).toBe("world_lore_entries",);
    expect(worldConfig.parentFk,).toBe("world_id",);
    expect(worldConfig.ownershipFkColumn,).toBe("owner_id",);
  });

  it("normalizes revealCondition and rarity values on write", async () => {
    expect(await actorConfig.valueTransforms!["revealCondition"]!({ keywords: ["a",], },),)
      .toBe('{"keywords":["a"]}',);

    expect(await actorConfig.valueTransforms!["rarity"]!("epic",),).toBe("epic",);
    expect(await actorConfig.valueTransforms!["rarity"]!("made-up",),).toBe("common",);
  });

  it("guards writes against invalid reveal-condition JSON", async () => {
    expect(
      await actorConfig.writeGuard!({
        body: { revealCondition: '{"keywords":["x"]}', },
        existing: null,
        userId: null,
        userRole: null,
      },),
    ).toEqual({
      ok: true,
    },);

    const rejected = await actorConfig.writeGuard!({
      body: { revealCondition: "not-json", },
      existing: null,
      userId: null,
      userRole: null,
    },);

    expect(rejected.ok,).toBe(false,);
  });

  it("applies the documented lore-entry defaults", () => {
    expect(actorConfig.defaults,).toEqual({
      selective: 0,
      caseSensitive: 0,
      enabled: "enabled",
      constant: 0,
      position: "before_char",
      insertionOrder: 100,
      priority: 100,
      sortOrder: 0,
    },);
  });

  it("does not let surface mappings clobber the 084 column bindings", () => {
    const hijacked = loreEntryConfig({
      parentPrefix: "actors",
      parentParam: "actorId",
      tableName: "actor_lore_entries",
      parentFk: "actor_id",
      ownershipTable: "actors",
      ownershipFkColumn: "user_id",
      extraFieldMappings: {
        revealCondition: "hijacked",
        rarity: "hijacked",
        timelineId: "hijacked",
      },
    },);

    expect(hijacked.fieldMappings["revealCondition"],).toBe("reveal_condition",);
    expect(hijacked.fieldMappings["rarity"],).toBe("rarity",);
    expect(hijacked.fieldMappings["timelineId"],).toBe("timeline_id",);
  });
});

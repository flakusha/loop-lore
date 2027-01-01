// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage for `extractProperNouns` / `classifyEntity` (entities.ts) and
 * `loadKnownEntities` / `isKnownEntity` (known.ts) in the hallucination
 * guard. Pure-function rows need no DB; the known-set rows use a per-test
 * migrated in-memory DB.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { ItemCategory, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertItems,
  insertLocations,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { classifyEntity, extractProperNouns, } from "./entities";
import { isKnownEntity, loadKnownEntities, } from "./known";

describe("extractProperNouns", () => {
  test("extracts single and multiword proper nouns in order", () => {
    expect(extractProperNouns("Elena Voss met Captain Reyes warmly.",),).toEqual([
      { name: "Elena Voss", type: "character", },
      { name: "Captain Reyes", type: "character", },
    ],);
  });

  test("deduplicates repeats, keeping first-seen order", () => {
    const found = extractProperNouns("Elena ran. Elena hid. Marcus watched Elena.",);
    expect(found.map((e,) => e.name),).toEqual(["Elena", "Marcus",],);
  });

  test("filters common sentence-start words and day/month names", () => {
    const found = extractProperNouns("The cart rolled on Monday. This surprised Elena.",);
    expect(found.map((e,) => e.name),).toEqual(["Elena",],);
  });

  // A common sentence-starter fused to a real proper noun in one regex
  // match ("However Elena") has the common prefix stripped, leaving the
  // proper noun as the entity name.
  test("a common word prefix does not glue onto the following proper noun", () => {
    expect(extractProperNouns("However Elena smiled.",).map((e,) => e.name),).toEqual(["Elena",],);
    expect(extractProperNouns("The Blacksmith forged a blade.",).map((e,) => e.name),).toEqual([
      "Blacksmith",
    ],);
  });

  // Only sentence-initial common words are starters; a mid-sentence name
  // that begins with a common word must survive unchanged.
  test("keeps common words that are legitimately part of a name", () => {
    expect(extractProperNouns("Elena met Will Turner at the docks.",).map((e,) => e.name),).toEqual([
      "Elena",
      "Will Turner",
    ],);

    expect(extractProperNouns("Elena visited The Red Keep.",).map((e,) => e.name),).toEqual([
      "Elena",
      "The Red Keep",
    ],);
  });

  test("returns nothing for empty, lowercase-only, and single-letter text", () => {
    expect(extractProperNouns("",),).toEqual([],);
    expect(extractProperNouns("the quick brown fox jumps.",),).toEqual([],);
    // The extractor needs a capital followed by at least one lowercase letter.
    expect(extractProperNouns("I saw A cat.",),).toEqual([],);
  });

  test("preserves the casing as written", () => {
    expect(extractProperNouns("elena Voss and ELENA VOSS left.",).map((e,) => e.name),).toEqual(["Voss",],);
  });

  test("classification uses whole-text context, so a location verb reclassifies every name", () => {
    // classifyEntity scans the whole text, not a window around the name:
    // "entered" is present, so every extracted name resolves to location.
    const found = extractProperNouns("Elena entered Eldoria and picked up the Moonblade.",);
    expect(found,).toEqual([
      { name: "Elena", type: "location", },
      { name: "Eldoria", type: "location", },
      { name: "Moonblade", type: "location", },
    ],);

    const items = extractProperNouns("Elena picked up the Moonblade.",);
    expect(items,).toEqual([
      { name: "Elena", type: "item", },
      { name: "Moonblade", type: "item", },
    ],);
  });

  test("multiword names are one entity, not overlapping single words", () => {
    const found = extractProperNouns("Mary Jane Watson waved at Peter Parker.",);
    expect(found.map((e,) => e.name),).toEqual(["Mary Jane Watson", "Peter Parker",],);
  });

  test("unicode punctuation and accented context do not swallow ASCII names", () => {
    const found = extractProperNouns("Elena — the café by the fjord — met Björn quietly.",);
    expect(found.map((e,) => e.name),).toContain("Elena",);
  });
});

describe("classifyEntity", () => {
  test("defaults to character when no indicator matches", () => {
    expect(classifyEntity("Elena", "Elena smiled warmly.",),).toBe("character",);
  });

  test("location indicators win over item and world indicators", () => {
    expect(classifyEntity("Eldoria", "Elena arrived in Eldoria, a kingdom realm.",),).toBe("location",);
    expect(classifyEntity("Moonblade", "Elena picked up the Moonblade in the vault.",),).toBe("location",);
  });

  test("item indicators classify as item when no location indicator is present", () => {
    expect(classifyEntity("Moonblade", "She was carrying the Moonblade home.",),).toBe("item",);
    expect(classifyEntity("Rations", "Elena found the Rations.",),).toBe("item",);
  });

  test("world indicators classify as world when no location or item indicator is present", () => {
    expect(classifyEntity("Avalonia", "Avalonia is a kingdom and realm of song.",),).toBe("world",);
  });

  test("an indicator only counts when the name actually appears in the text", () => {
    expect(classifyEntity("Ghost", "Elena entered the cave quietly.",),).toBe("character",);
  });

  test("matching is case-insensitive for both name and indicators", () => {
    expect(classifyEntity("ELENA", "elena ARRIVED at the gate.",),).toBe("location",);
    expect(classifyEntity("eldoria", "Elena entered Eldoria.",),).toBe("location",);
  });

  test("a name that is only a substring prefix does not absorb indicators meant for another word", () => {
    // "Elena" is not a substring of "Elenora", so the item verb must not leak.
    expect(classifyEntity("Elena", "Elenora picked up the lantern.",),).toBe("character",);
  });
});

describe("loadKnownEntities / isKnownEntity", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;
  let worldId: string;
  let otherWorldId: string;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  /** Seeds one world with an actor, a location, and an item. */
  async function seedWorld(name: string,): Promise<string> {
    const ownerId = await insertUsers(db, `owner-${name}`, name,);
    const id = await insertWorlds(db, ownerId, name,);
    await insertActors(db, "Elena Voss",);
    await insertLocations(db, id, "Eldoria",);
    await insertItems(db, id, "Moonblade", ItemCategory.Weapon, { approved_at: new Date().toISOString(), },);
    return id;
  }

  test("an empty database yields empty known sets", async () => {
    const known = await loadKnownEntities(db,);
    expect(known.actors.size,).toBe(0,);
    expect(known.locations.size,).toBe(0,);
    expect(known.items.size,).toBe(0,);
    expect(known.worlds.size,).toBe(0,);
    expect(isKnownEntity("Elena", known, [], [],),).toBe(false,);
  });

  test("loads actors lowercased with a first-name alias, plus locations, items, and worlds", async () => {
    worldId = await seedWorld("Avalonia",);

    const known = await loadKnownEntities(db, worldId,);

    expect(known.actors.has("elena voss",),).toBe(true,);
    expect(known.actors.has("elena",),).toBe(true,);
    expect(known.locations.has("eldoria",),).toBe(true,);
    expect(known.items.has("moonblade",),).toBe(true,);
    expect(known.worlds.has("avalonia",),).toBe(true,);
  });

  test("worldId scopes locations and items but not actors or worlds", async () => {
    worldId = await seedWorld("Avalonia",);
    otherWorldId = await seedWorld("Borduria",);
    await insertLocations(db, otherWorldId, "Foreign Town",);
    await insertItems(db, otherWorldId, "Foreign Blade", ItemCategory.Weapon, {
      approved_at: new Date().toISOString(),
    },);

    const scoped = await loadKnownEntities(db, worldId,);
    expect(scoped.locations.has("eldoria",),).toBe(true,);
    expect(scoped.locations.has("foreign town",),).toBe(false,);
    expect(scoped.items.has("moonblade",),).toBe(true,);
    expect(scoped.items.has("foreign blade",),).toBe(false,);
    // Worlds are loaded unscoped.
    expect(scoped.worlds.has("borduria",),).toBe(true,);
    expect(scoped.worlds.has("avalonia",),).toBe(true,);

    const unscoped = await loadKnownEntities(db,);
    expect(unscoped.locations.has("foreign town",),).toBe(true,);
    expect(unscoped.items.has("foreign blade",),).toBe(true,);
    expect(unscoped.worlds.has("borduria",),).toBe(true,);
  });

  test("isKnownEntity matches case-insensitively across every set and honours allowedNames", async () => {
    worldId = await seedWorld("Avalonia",);
    const known = await loadKnownEntities(db, worldId,);

    expect(isKnownEntity("ELENA VOSS", known, [], [],),).toBe(true,);
    expect(isKnownEntity("Eldoria", known, [], [],),).toBe(true,);
    expect(isKnownEntity("Moonblade", known, [], [],),).toBe(true,);
    expect(isKnownEntity("Avalonia", known, [], [],),).toBe(true,);
    expect(isKnownEntity("Nobody", known, [], [],),).toBe(false,);
    expect(isKnownEntity("ephemeral-npc", known, [], [], new Set(["ephemeral-npc",],),),).toBe(true,);
    // allowedNames is checked against the lowercased name only.
    expect(isKnownEntity("EPHEMERAL-NPC", known, [], [], new Set(["ephemeral-npc",],),),).toBe(true,);
  });

  test("a pending (unapproved) definition is not offered as a known entity", async () => {
    const ownerId = await insertUsers(db, "owner-pendingguard", "Pendingguard",);
    const wid = await insertWorlds(db, ownerId, "Pendingguard",);
    await insertActors(db, "Elena Voss",);
    await insertLocations(db, wid, "Eldoria",);
    await insertItems(db, wid, "Moonblade", ItemCategory.Weapon, { approved_at: new Date().toISOString(), },);
    await insertItems(db, wid, "Whisper Shard", ItemCategory.Weapon,);

    const known = await loadKnownEntities(db, wid,);
    expect(known.items.has("whisper shard",),).toBe(false,);
    expect(known.items.has("moonblade",),).toBe(true,);
  });
});

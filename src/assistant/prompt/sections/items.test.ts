// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Tests for the items prompt section. */
import { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { estimateTokens, } from "../../../chat/token-utils";
import { PromptSection, } from "../../../config/sections/prompt";
import type { DB, } from "../../../db/schema";
import { createLogger, } from "../../../logger";
import { createTestDb, resetTestDb, } from "../../../test-utils/create-test-db";
import {
  insertActorItems,
  insertActors,
  insertChats,
  insertItems,
  insertLocations,
  insertLocationStorage,
  insertLocationStorageItems,
  insertUsers,
  insertWorldItems,
  insertWorlds,
} from "../../../test-utils/insert-helpers";
import { ITEM_DESCRIPTION_MAX_LENGTH, } from "../../../validation/schemas/story-items";
import type { AssembleContext, } from "../types";
import { itemsSection, } from "./items";
import { MAX_ITEM_TOKENS, } from "./lore-budget";

createLogger({ level: "error", },);

let db: Kysely<DB>;
let sqlite: Database;

beforeAll(async () => {
  const testDb = await createTestDb();
  db = testDb.db;
  sqlite = testDb.sqlite;
},);

afterAll(async () => {
  await db.destroy();
},);

beforeEach(async () => {
  resetTestDb(sqlite,);
  await insertUsers(db, "owner", "Owner", { id: "user-owner", },);
  await insertWorlds(db, "user-owner", "items-prompt-world", { id: "items-world", },);
  await insertLocations(db, "items-world", "loc-a", { id: "loc-a", },);
  await insertLocations(db, "items-world", "loc-b", { id: "loc-b", },);
  // actor_items.actor_id is FK-enforced: seed the speaking actor first.
  await insertActors(db, "Speaker", { id: "actor-1", },);
  await insertChats(db, "Chat", "user-owner", {
    id: "chat-1",
    world_id: "items-world",
    current_location_id: "loc-a",
  },);
},);

function ctx(overrides: Partial<AssembleContext> = {},): AssembleContext {
  return {
    db,
    actor: { id: "actor-1", },
    chat: { id: "chat-1", world_id: "items-world", current_location_id: "loc-a", mode: "story", },
    ...overrides,
  } as AssembleContext;
}

/** Unwrap the single system message; throws (via at) when the section was omitted. */
async function contentOf(context: AssembleContext,): Promise<string> {
  const out = await itemsSection.build(context,);
  expect(out.length,).toBe(1,);
  expect(out[0]?.role,).toBe("system",);
  return out[0]?.content as string;
}

describe("itemsSection", () => {
  test("always enabled; build decides omission", () => {
    expect(itemsSection.enabled(ctx(),),).toBe(true,);
  });

  test("omits the section entirely when nothing is carried or visible", async () => {
    const out = await itemsSection.build(ctx(),);
    expect(out,).toEqual([],);
  });

  test("renders carried items with quantity and row description", async () => {
    await insertActorItems(db, "actor-1", "Iron Sword", "weapon", {
      id: "ai-1",
      description: "Notched but loyal.",
      quantity: 2,
    },);

    const content = await contentOf(ctx(),);
    expect(content,).toContain("<items>",);
    expect(content,).toContain("Carried:",);
    expect(content,).toContain("- Iron Sword x2: Notched but loyal.",);
    expect(content,).not.toContain("Visible here:",);
  });

  test("falls back to the linked definition description and truncates at 1000 chars", async () => {
    const long = "d".repeat(ITEM_DESCRIPTION_MAX_LENGTH + 200,);
    const defId = await insertItems(db, "items-world", "Fallback Blade", "weapon", {
      id: "def-1",
      description: long,
    },);

    await insertActorItems(db, "actor-1", "Fallback Blade", "weapon", {
      id: "ai-1",
      description: null,
      item_id: defId,
      quantity: 1,
    },);

    const content = await contentOf(ctx(),);
    expect(content,).toContain("- Fallback Blade x1: " + "d".repeat(ITEM_DESCRIPTION_MAX_LENGTH,),);
    expect(content,).not.toContain("d".repeat(ITEM_DESCRIPTION_MAX_LENGTH + 1,),);
  });

  test("renders visible world items and hides inactive/hidden ones", async () => {
    const def = await insertItems(db, "items-world", "Chest", "container", {
      id: "def-chest",
      description: "Half buried.",
    },);

    const hiddenDef = await insertItems(db, "items-world", "Trapdoor", "container", {
      id: "def-trap",
      description: "Secret.",
    },);

    await insertWorldItems(db, "items-world", def, {
      id: "wi-visible",
      location_id: "loc-a",
      quantity: 1,
    },);

    await insertWorldItems(db, "items-world", def, {
      id: "wi-other-loc",
      location_id: "loc-b",
      quantity: 1,
    },);

    await insertWorldItems(db, "items-world", def, {
      id: "wi-hidden",
      location_id: "loc-a",
      quantity: 1,
      visibility: "hidden",
    },);

    await insertWorldItems(db, "items-world", def, {
      id: "wi-inactive",
      location_id: "loc-a",
      quantity: 1,
      is_active: 0,
    },);

    await insertWorldItems(db, "items-world", hiddenDef, {
      id: "wi-nowhere",
      location_id: null,
      quantity: 1,
    },);

    const content = await contentOf(ctx(),);
    expect(content,).toContain("Visible here:",);
    expect(content,).toContain("- Chest x1: Half buried.",);
    expect(content,).not.toContain("Trapdoor",);
    expect(content.match(/Chest x1/g,)?.length,).toBe(1,);
  });

  test("unions location storage contents into the visible group", async () => {
    const def = await insertItems(db, "items-world", "Lockpick", "tool", {
      id: "def-pick",
      description: "Bent but useful.",
    },);

    const storageId = await insertLocationStorage(db, "items-world", "loc-a", "Crate",);
    await insertLocationStorageItems(db, storageId, def, { quantity: 4, },);

    const content = await contentOf(ctx(),);
    expect(content,).toContain("Visible here:",);
    expect(content,).toContain("- Lockpick x4: Bent but useful.",);
  });

  test("renders both groups together", async () => {
    await insertActorItems(db, "actor-1", "Torch", "tool", {
      id: "ai-torch",
      quantity: 3,
    },);

    const def = await insertItems(db, "items-world", "Amulet", "misc", {
      id: "def-amulet",
      description: "Warm to the touch.",
    },);

    await insertWorldItems(db, "items-world", def, {
      id: "wi-amulet",
      location_id: "loc-a",
      quantity: 1,
    },);

    const content = await contentOf(ctx(),);
    expect(content.indexOf("Carried:",),).toBeLessThan(content.indexOf("Visible here:",),);
    expect(content,).toContain("- Torch x3",);
    expect(content,).toContain("- Amulet x1: Warm to the touch.",);
  });

  test("null-location chat renders the carried group only", async () => {
    await insertActorItems(db, "actor-1", "Map", "tool", {
      id: "ai-map",
      description: "Hand-drawn.",
      quantity: 1,
    },);

    const def = await insertItems(db, "items-world", "Statue", "container", {
      id: "def-statue",
      description: "Visible at loc-a but chat has no location.",
    },);

    await insertWorldItems(db, "items-world", def, {
      id: "wi-statue",
      location_id: "loc-a",
      quantity: 1,
    },);

    const content = await contentOf(ctx({
      chat: { id: "chat-1", world_id: "items-world", current_location_id: null, mode: "story", },
    },),);

    expect(content,).toContain("- Map x1: Hand-drawn.",);
    expect(content,).not.toContain("Visible here:",);
    expect(content,).not.toContain("Statue",);
  });

  test("budget cap drops the tail deterministically", async () => {
    // 12 lines x ~430+ chars: the accumulated estimate passes 1024 mid-run.
    const description = "x".repeat(400,);
    for (let i = 0; i < 12; i++) {
      await insertActorItems(db, "actor-1", `Item ${String(i,).padStart(2, "0",)}`, "tool", {
        id: `ai-${i}`,
        description,
        quantity: 1,
      },);
    }

    const content = await contentOf(ctx(),);
    const lines = content.split("\n",).filter((l,) => l.startsWith("- ",));

    // Reproduce the documented greedy cap: keep lines while the running
    // estimate fits; assert the section honoured it and the remainder fell.
    let total = 0;
    let expected = 0;
    for (let i = 0; i < 12; i++) {
      const cost = estimateTokens(`- Item ${String(i,).padStart(2, "0",)} x1: ${description}`,);
      if (total + cost > MAX_ITEM_TOKENS) { break; }
      total += cost;
      expected++;
    }

    expect(lines.length,).toBe(expected,);
    expect(lines.length,).toBeLessThan(12,);
    expect(total,).toBeLessThanOrEqual(MAX_ITEM_TOKENS,);
    expect(content,).toContain("- Item 00 x1:",);
    expect(content,).not.toContain(`- Item ${String(lines.length,).padStart(2, "0",)} x1:`,);
  });

  test("prompt.itemsTokenBudget config override caps the section", async () => {
    const description = "x".repeat(400,);
    for (let i = 0; i < 12; i++) {
      await insertActorItems(db, "actor-1", `Item ${String(i,).padStart(2, "0",)}`, "tool", {
        id: `ai-${i}`,
        description,
        quantity: 1,
      },);
    }

    const content = await contentOf(ctx({
      config: { prompt: new PromptSection({ itemsTokenBudget: 128, },), } as AssembleContext["config"],
    },),);

    const lines = content.split("\n",).filter((l,) => l.startsWith("- ",));
    const total = lines.reduce((sum, l,) => sum + estimateTokens(l,), 0,);

    expect(total,).toBeLessThanOrEqual(128,);
    expect(lines.length,).toBeLessThan(12,);
    expect(content,).toContain("- Item 00 x1:",);
    expect(content,).not.toContain("- Item 01 x1:",);
  });
});

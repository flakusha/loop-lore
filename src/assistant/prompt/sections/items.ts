// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Items prompt section — surfaces the speaking actor's carried items plus
 * items visible at the chat's current location (world_items + location
 * storage contents), one labelled group per source.
 *
 * No items anywhere → build() returns [] so the section is fully omitted.
 */
import { type Kysely, } from "kysely";
import { estimateTokens, } from "../../../chat/token-utils";
import { clampPromptBudget, } from "../../../config/sections/prompt";
import { type DB, } from "../../../db/schema";
import { ITEM_DESCRIPTION_MAX_LENGTH, } from "../../../validation/schemas/story-items";
import { wrapSection, } from "../../xml-utils";
import { resolveSectionBudget, } from "../budgets";
import type { SectionBuilder, } from "../types";

/** One renderable item line before budgeting. */
interface ItemLine {
  name: string;
  quantity: number;
  description: string | null;
}

/** Carried inventory: prefer the row's own description, else the linked definition's. */
async function carriedItems(db: Kysely<DB>, actorId: string,): Promise<ItemLine[]> {
  const rows = await db
    .selectFrom("actor_items",)
    .leftJoin("items", "items.id", "actor_items.item_id",)
    .select([
      "actor_items.name",
      "actor_items.quantity",
      "actor_items.description",
      "items.description as item_description",
    ],)
    .where("actor_items.actor_id", "=", actorId,)
    .orderBy("actor_items.sort_order", "asc",)
    .orderBy("actor_items.id", "asc",)
    .limit(200,)
    .execute();

  return rows.map((row,) => ({
    name: row.name,
    quantity: row.quantity,
    description: row.description?.trim() || row.item_description?.trim() || null,
  }));
}

/** Visible, active world_items at the location (hidden/inactive excluded). */
async function visibleAtLocation(db: Kysely<DB>, worldId: string, locationId: string,): Promise<ItemLine[]> {
  const rows = await db
    .selectFrom("world_items",)
    .innerJoin("items", "items.id", "world_items.item_id",)
    .select(["items.name", "world_items.quantity", "items.description",],)
    .where("world_items.location_id", "=", locationId,)
    .where("world_items.world_id", "=", worldId,)
    .where("world_items.visibility", "=", "visible",)
    .where("world_items.is_active", "=", 1,)
    .orderBy("items.name", "asc",)
    .orderBy("world_items.id", "asc",)
    .execute();

  return rows.map((row,) => ({
    name: row.name,
    quantity: row.quantity,
    description: row.description?.trim() || null,
  }));
}

/** Definition-keyed contents of the location's storage containers. */
async function storedAtLocation(db: Kysely<DB>, worldId: string, locationId: string,): Promise<ItemLine[]> {
  const rows = await db
    .selectFrom("location_storage_items",)
    .innerJoin("location_storage", "location_storage.id", "location_storage_items.storage_id",)
    .innerJoin("items", "items.id", "location_storage_items.item_id",)
    .select(["items.name", "location_storage_items.quantity", "items.description",],)
    .where("location_storage.location_id", "=", locationId,)
    .where("location_storage.world_id", "=", worldId,)
    .orderBy("items.name", "asc",)
    .orderBy("location_storage_items.id", "asc",)
    .execute();

  return rows.map((row,) => ({
    name: row.name,
    quantity: row.quantity,
    description: row.description?.trim() || null,
  }));
}

/** `- name x<quantity>: <description>` — description omitted when null, capped at the definition bound. */
function renderLine(line: ItemLine,): string {
  const base = `- ${line.name} x${line.quantity}`;
  const description = line.description == null
    ? null
    : line.description.slice(0, ITEM_DESCRIPTION_MAX_LENGTH,);

  return description ? `${base}: ${description}` : base;
}

/**
 * Drop lines that would push the running token estimate past `budget`;
 * remaining lines keep their render order.
 */
function withinBudget(lines: string[], budget: number,): string[] {
  const kept: string[] = [];
  let total = 0;
  for (const line of lines) {
    const cost = estimateTokens(line,);
    if (total + cost > budget) { continue; }
    total += cost;
    kept.push(line,);
  }

  return kept;
}

export const itemsSection: SectionBuilder = {
  name: "items",
  enabled: () => true,

  build: async (ctx,) => {
    const locationId = ctx.chat.current_location_id ?? null;
    const worldId = ctx.chat.world_id ?? null;

    const carried = await carriedItems(ctx.db, ctx.actor.id,);
    const visible = locationId != null && worldId != null
      ? await visibleAtLocation(ctx.db, worldId, locationId,)
      : [];

    const stored = locationId != null && worldId != null
      ? await storedAtLocation(ctx.db, worldId, locationId,)
      : [];

    const carriedLines = carried.map(renderLine,);
    const visibleLines = [...visible, ...stored,].map(renderLine,);
    if (carriedLines.length === 0 && visibleLines.length === 0) {
      return [];
    }

    const budget = ctx.itemsTokenBudget !== undefined
      ? clampPromptBudget(ctx.itemsTokenBudget,)
      : await resolveSectionBudget(ctx, "items",);

    const groups: string[] = [];
    const budgetedCarried = withinBudget(carriedLines, budget,);
    if (budgetedCarried.length > 0) {
      groups.push("Carried:", ...budgetedCarried,);
    }

    const budgetedVisible = withinBudget(visibleLines, budget,);
    if (budgetedVisible.length > 0) {
      groups.push("Visible here:", ...budgetedVisible,);
    }

    if (groups.length === 0) {
      return [];
    }

    return [{
      role: "system",
      content: wrapSection("items", groups.join("\n",),),
    },];
  },
};

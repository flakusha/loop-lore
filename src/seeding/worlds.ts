// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/seeding/worlds.ts — config-driven world seeding
//
// Creates configured worlds (TASK-content-seeding-environment-overrides) on
// startup, owned by a prepopulated user, with optional child locations.
//
// Idempotent per (owner, name): a world with the same name already owned by
// that user is skipped (locations are seeded only on first creation). Unknown
// creators are skipped with a warning.

import type { Kysely, } from "kysely";
import type { LorebookData, } from "../characters/spec/lorebook";
import type { SeedItem, SeedQuest, SeedWorld, } from "../config/schema";
import { ItemCategory, ItemRarity, LoreEntryStatus, StackableState, } from "../db/enums";
import { QuestCategory, QuestStatus, QuestType, } from "../db/enums-story/quests";
import type { DB, } from "../db/schema";
import type { Logger, } from "../logger";
import { safeJsonStringify, uid, } from "../utils";
import { recordSeedAudit, } from "./audit";

/**
 * Seed worlds (and their child locations) from config.
 * @param database - Kysely instance
 * @param worlds - World definitions (creator referenced by username)
 * @param userById - Username → user id map
 * @param log - Logger child
 * @returns number of worlds created
 */
export async function seedWorlds(
  database: Kysely<DB>,
  worlds: readonly SeedWorld[],
  userById: ReadonlyMap<string, string>,
  log: Logger,
): Promise<number> {
  let created = 0;
  for (const world of worlds) {
    const ownerId = userById.get(world.creator,);
    if (!ownerId) {
      log.warn(`Skipping world "${world.name}": creator "${world.creator}" not found`,);
      continue;
    }

    const existing = await database
      .selectFrom("worlds",)
      .select("id",)
      .where("owner_id", "=", ownerId,)
      .where("name", "=", world.name,)
      .executeTakeFirst();

    if (existing) {
      log.debug(`World "${world.name}" already exists — skipping`,);
      continue;
    }

    const worldId = uid();
    await database
      .insertInto("worlds",)
      .values({
        id: worldId,
        owner_id: ownerId,
        name: world.name,
        description: world.description ?? null,
        visibility: world.visibility ?? "private",
        publication_status: world.visibility === "public" ? "published" : "draft",
        kind: "rpg",
      },)
      .execute();

    await recordSeedAudit(database, "world", worldId, {
      name: world.name,
      creator: world.creator,
      locations: world.locations?.length ?? 0,
    },);

    created += 1;

    const locations = world.locations ?? [];
    if (locations.length > 0) {
      await database
        .insertInto("locations",)
        .values(locations.map((location,) => ({
          id: uid(),
          world_id: worldId,
          name: location.name,
          description: location.description ?? null,
        })),)
        .execute();
    }

    // Items + quests seed only on first world creation (same idempotency
    // scope as locations) so re-runs never duplicate definitions.
    await seedWorldItems(database, worldId, world.items ?? [],);
    await seedWorldQuests(database, worldId, ownerId, world.quests ?? [],);
    // Lorebook seeds on world creation only (existing worlds skip above),
    // mirroring importLorebook's field mapping onto world_lore_entries.
    await seedWorldLore(database, worldId, world.lorebook,);

    log.info(`Seeded world "${world.name}" (creator ${world.creator})`,);
  }

  return created;
}

/**
 * Seed item definitions inside a freshly created world.
 * @param database - Kysely instance
 * @param worldId - Target world id
 * @param items - Item definitions from config
 */
async function seedWorldItems(
  database: Kysely<DB>,
  worldId: string,
  items: readonly SeedItem[],
): Promise<void> {
  if (items.length === 0) { return; }
  await database
    .insertInto("items",)
    .values(items.map((item,) => ({
      id: uid(),
      world_id: worldId,
      name: item.name,
      description: item.description ?? null,
      category: item.category ?? ItemCategory.Misc,
      rarity: item.rarity ?? ItemRarity.Common,
      stackable: (item.maxStack ?? 1) > 1
        ? StackableState.Stackable
        : StackableState.Unique,
      max_stack: Math.max(1, item.maxStack ?? 1,),
      properties: "{}",
      value: item.value ?? 0,
      weight: item.weight ?? 0,
    })),)
    .execute();
}

/**
 * Seed quests inside a freshly created world.
 * @param database - Kysely instance
 * @param worldId - Target world id
 * @param ownerId - Creator user id for the quests
 * @param quests - Quest definitions from config
 */
async function seedWorldQuests(
  database: Kysely<DB>,
  worldId: string,
  ownerId: string,
  quests: readonly SeedQuest[],
): Promise<void> {
  if (quests.length === 0) { return; }
  await database
    .insertInto("quests",)
    .values(quests.map((quest,) => ({
      id: uid(),
      world_id: worldId,
      creator_id: ownerId,
      name: quest.name,
      description: quest.description ?? null,
      type: quest.type ?? QuestType.Collection,
      category: quest.category ?? QuestCategory.Side,
      status: quest.status ?? QuestStatus.Active,
      target: Math.max(1, quest.target ?? 1,),
    })),)
    .execute();
}

/**
 * Seed lorebook entries inside a freshly created world.
 * ponytail: field mapping mirrors `importLorebook` (actor table) and the
 * world-import bundle mapping (world_lore_entries); `importLorebook` itself
 * only writes `actor_lore_entries`, so a world variant is required. Unify
 * if/when a shared lore-row builder is extracted.
 * @param database - Kysely instance
 * @param worldId - Target world id
 * @param lorebook - Optional canonical LorebookData from config
 */
async function seedWorldLore(
  database: Kysely<DB>,
  worldId: string,
  lorebook: LorebookData | undefined,
): Promise<void> {
  if (!lorebook || lorebook.entries.length === 0) { return; }
  const jsonList = (value: unknown,): string => {
    const result = safeJsonStringify(value ?? [],);
    return result.ok ? result.value : "[]";
  };

  for (const [index, entry,] of lorebook.entries.entries()) {
    await database
      .insertInto("world_lore_entries",)
      .values({
        id: uid(),
        world_id: worldId,
        name: entry.name || null,
        content: entry.content,
        keys: jsonList(entry.keys,),
        secondary_keys: "[]",
        selective: entry.selective ? 1 : 0,
        case_sensitive: entry.case_sensitive ? 1 : 0,
        enabled: entry.enabled ? LoreEntryStatus.Enabled : LoreEntryStatus.Disabled,
        constant: entry.constant ? 1 : 0,
        position: entry.position,
        insertion_order: entry.insertion_order,
        priority: entry.priority,
        comment: entry.comment ?? null,
        sort_order: entry.id ?? index,
        key_type: entry.key_type ?? (entry.use_regex ? "regex" : "keyword"),
        key_groups: jsonList(entry.key_groups,),
        scan_depth: entry.scan_depth ?? null,
        activation_chance: entry.activation_chance ?? null,
      },)
      .execute();
  }
}

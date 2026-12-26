// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 370
// One transactional bundle import: every section shares the id maps built for
// the sections before it (locations -> quests/lore remap), so the sections
// cannot be split without threading those maps through each helper.

import type { Insertable, Kysely, } from "kysely";
import {
  DifficultyReroll,
  DifficultyState,
  LOCATION_DEPTH_LIMIT,
  LoreEntryStatus,
  LorePosition,
  PublicationStatus,
  QuestStatus,
  QuestType,
  WorldKind,
  WorldVisibility,
} from "../../db/enums-story";
import type { DB, Locations, LocationStates, Quests, WorldLoreEntries, Worlds, WorldStates, } from "../../db/schema";
import { getLogger, type Logger, } from "../../logger";
import { indexWorldLoreSearchTokens, } from "../../search";
import { jsonStringifyOr, safeJsonParse, uid, } from "../../utils";
import type { WorldBundle, } from "../export-shared";
import { num, rowOf, rowsOf, str, strOrNull, } from "./rows";
import type { ImportCounts, } from "./types";

/**
 * Thrown when a bundle's location parent graph is invalid (cycle, self-parent,
 * cross-world edge or depth above LOCATION_DEPTH_LIMIT). Each would wedge the
 * recursive-CTE path-rewrite trigger, same hazard as the PUT reparent P0.
 */
export class ImportCycleError extends Error {
  constructor(message: string,) {
    super(message,);
    this.name = "ImportCycleError";
  }
}

const importLog = (): Logger => getLogger().child({ module: "world-import", },);

/**
 * Coerce a bundle enum field to its vocabulary. An out-of-vocabulary value
 * falls back to the default (logged) instead of the unchecked `as` cast that
 * persisted arbitrary strings or tripped a CHECK constraint as a raw 500.
 * @param value - the raw bundle value
 * @param allowed - the enum value map
 * @param field - the bundle field name, for the coercion log line
 * @param fallback - the default used when the value is absent or invalid
 */
function enumOr<T extends string,>(
  value: unknown,
  allowed: Record<string, T>,
  field: string,
  fallback: T,
): T {
  const match = Object.entries(allowed,).find((entry,) => entry[1] === value);
  if (match) { return match[1]; }
  if (value !== undefined && value !== null) {
    importLog().warn("world bundle enum coerced to default", {
      field,
      value: String(value,),
      fallback,
    },);
  }

  return fallback;
}

/**
 * Remap a stored lore `audience_scope` location subject through the imported
 * location id map. An unmapped location subject clears the scope instead of
 * keeping a foreign id; malformed JSON is preserved untouched so odd stored
 * data cannot abort the import.
 * @param raw - the bundle row's audience_scope JSON string
 * @param locationIdMap - old location id -> new location id
 * @returns the remapped JSON string, null when cleared, or raw when untouched
 */
function remapAudienceScope(raw: string | null, locationIdMap: Map<string, string>,): string | null {
  if (!raw) { return raw; }
  const parsed = safeJsonParse<unknown>(raw,);
  if (!parsed.ok || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value,)) {
    return raw;
  }

  const scope = parsed.value as Record<string, unknown>;
  const subject = scope.subject;
  if (!subject || typeof subject !== "object" || Array.isArray(subject,)) { return raw; }
  const subjectRecord = subject as Record<string, unknown>;
  if (subjectRecord.kind !== "location") { return raw; }
  const oldId = typeof subjectRecord.locationId === "string" ? subjectRecord.locationId : null;
  const newId = oldId ? locationIdMap.get(oldId,) : undefined;
  if (!newId) { return null; }
  subjectRecord.locationId = newId;
  return jsonStringifyOr(scope, raw,);
}

/**
 * Remap quest reward `unlockQuests` ids through the pre-assigned quest map.
 * Unmapped ids are dropped and all other reward fields are preserved; malformed
 * JSON is kept verbatim.
 * @param raw - the bundle row's rewards JSON string
 * @param questIdMap - old quest id -> new quest id
 * @returns the remapped rewards JSON string
 */
function remapQuestRewards(raw: string, questIdMap: Map<string, string>,): string {
  const parsed = safeJsonParse<unknown>(raw,);
  if (!parsed.ok || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value,)) {
    return raw;
  }

  const rewards = parsed.value as Record<string, unknown>;
  if (!Array.isArray(rewards.unlockQuests,)) { return raw; }
  rewards.unlockQuests = rewards.unlockQuests.flatMap((oldId,) => {
    const mapped = typeof oldId === "string" ? questIdMap.get(oldId,) : undefined;
    return mapped ? [mapped,] : [];
  },);

  return jsonStringifyOr(rewards, raw,);
}

/**
 * Validate the location parent graph before any write and return the old ids
 * that are safe to remap as parents. Rows without a `world_id` are treated as
 * belonging to the bundle's world (hand-built bundles omit it).
 * @param locationRows
 * @param bundleWorldId
 * @throws {ImportCycleError} if the graph is invalid
 */
function assertValidParentGraph(
  locationRows: ReturnType<typeof rowsOf>,
  bundleWorldId: string | undefined,
): Set<string> {
  const parentOf = new Map<string, string>();
  const worldOf = new Map<string, string | null>();
  const ids = new Set<string>();
  for (const row of locationRows) {
    const oldId = str(row, "id",);
    if (!oldId) { continue; }
    ids.add(oldId,);
    const worldId = str(row, "world_id",);
    worldOf.set(oldId, worldId ?? null,);
    if (bundleWorldId && worldId && worldId !== bundleWorldId) {
      throw new ImportCycleError(`location ${oldId} belongs to a different world`,);
    }

    const oldParent = str(row, "parent_location_id",);
    if (!oldParent) { continue; }
    if (oldId === oldParent) {
      throw new ImportCycleError(`location ${oldId} cannot be its own parent`,);
    }

    parentOf.set(oldId, oldParent,);
  }

  const validatedParents = new Set<string>();
  for (const [id, parent,] of parentOf) {
    const childWorld = worldOf.get(id,) ?? null;
    const parentWorld = worldOf.get(parent,);
    if (parentWorld !== undefined && parentWorld !== childWorld) {
      throw new ImportCycleError(`location ${id} has a cross-world parent`,);
    }

    if (ids.has(parent,)) { validatedParents.add(parent,); }
  }

  // Each row walks its own chain: a shared visited cache would let a chain
  // first seen from a short branch skip the depth check on a longer one.
  for (const [id, parent,] of parentOf) {
    let depth = 1;
    let cursor: string | undefined = parent;
    const chain = new Set<string>([id,],);
    while (cursor) {
      if (chain.has(cursor,)) {
        throw new ImportCycleError(`location parent graph contains a cycle at ${cursor}`,);
      }

      chain.add(cursor,);
      depth++;
      if (depth > LOCATION_DEPTH_LIMIT) {
        throw new ImportCycleError(`location parent graph exceeds depth limit (${LOCATION_DEPTH_LIMIT})`,);
      }

      cursor = parentOf.get(cursor,);
    }
  }

  return validatedParents;
}

/**
 * Re-insert a {@link WorldBundle} as a new world owned by `userId`.
 * Generates fresh ids for every row and remaps parent/child foreign keys so
 * the bundle round-trips without colliding with existing rows.
 * @param database
 * @param userId
 * @param bundle
 * @returns the new world id and per-table import counts.
 */
export async function importWorldBundle(
  database: Kysely<DB>,
  userId: string,
  bundle: WorldBundle,
): Promise<{ worldId: string; counts: ImportCounts }> {
  return database.transaction().execute(async (trx,) => {
    const worldId = uid();
    const counts: ImportCounts = {
      world: 1,
      locations: 0,
      world_lore_entries: 0,
      quests: 0,
      world_states: 0,
      location_states: 0,
    };

    const world = rowOf(bundle.world,);
    const worldValues: Insertable<Worlds> = {
      id: worldId,
      owner_id: userId,
      name: str(world ?? {}, "name",) ?? "Imported World",
      description: strOrNull(world ?? {}, "description",),
      lore: strOrNull(world ?? {}, "lore",),
      publication_status: enumOr(
        world?.publication_status,
        PublicationStatus,
        "world.publication_status",
        PublicationStatus.Draft,
      ),
      kind: enumOr(world?.kind, WorldKind, "world.kind", WorldKind.Rpg,),
      visibility: enumOr(world?.visibility, WorldVisibility, "world.visibility", WorldVisibility.Private,),
      scan_depth: num(world ?? {}, "scan_depth",) ?? 100,
      token_budget: num(world ?? {}, "token_budget",) ?? 2000,
      difficulty_modifier: num(world ?? {}, "difficulty_modifier",) ?? 1,
      difficulty_reroll: enumOr(
        world?.difficulty_reroll,
        DifficultyReroll,
        "world.difficulty_reroll",
        DifficultyReroll.None,
      ),
      difficulty_state: enumOr(
        world?.difficulty_state,
        DifficultyState,
        "world.difficulty_state",
        DifficultyState.Normal,
      ),
      nsfw_override: strOrNull(world ?? {}, "nsfw_override",),
    };

    await trx.insertInto("worlds",).values(worldValues,).execute();

    // ── locations ───────────────────────────────────────────────
    // Pre-assign new ids so parent references can be mapped regardless of the
    // order locations appear in the bundle. Insert with a null parent first to
    // avoid FK ordering issues, then backfill parents in a second pass.
    const locationRows = rowsOf(bundle.locations,);

    // Validate the parent graph BEFORE inserting anything — an invalid edge
    // would wedge the recursive-CTE path-rewrite trigger.
    const validatedParents = assertValidParentGraph(locationRows, str(world ?? {}, "id",),);
    const locationIdMap = new Map<string, string>();
    const locationValues: Insertable<Locations>[] = [];
    for (const row of locationRows) {
      const oldId = str(row, "id",);
      const newId = uid();
      if (oldId) { locationIdMap.set(oldId, newId,); }
      locationValues.push({
        id: newId,
        world_id: worldId,
        name: str(row, "name",) ?? "Unnamed Location",
        description: strOrNull(row, "description",),
        publication_status: enumOr(
          row.publication_status,
          PublicationStatus,
          "location.publication_status",
          PublicationStatus.Draft,
        ),
        parent_location_id: null,
        connections: str(row, "connections",) ?? "[]",
      },);
    }

    // Rewrite travel-connection ids BEFORE the insert: connections may
    // reference locations that appear later in the bundle, so the id map is
    // only complete once every row has been pre-assigned a new id. Ids that
    // do not resolve inside the bundle are dropped rather than left dangling
    // in the imported world (BUG-world-import-quest-time-location-id).
    for (let i = 0; i < locationRows.length; i++) {
      const row = locationRows[i];
      const values = locationValues[i];
      if (!row || !values) { continue; }
      const raw = str(row, "connections",) ?? "[]";
      const parsed = safeJsonParse<unknown>(raw,);
      const connIds = parsed.ok && Array.isArray(parsed.value,)
        ? parsed.value.filter((id,): id is string => typeof id === "string")
        : [];

      values.connections = jsonStringifyOr(
        connIds.flatMap((oldId,) => {
          const mapped = locationIdMap.get(oldId,);
          return mapped ? [mapped,] : [];
        },),
        "[]",
      );
    }

    if (locationValues.length > 0) {
      await trx.insertInto("locations",).values(locationValues,).execute();
    }

    counts.locations = locationValues.length;

    for (const row of locationRows) {
      const oldParent = str(row, "parent_location_id",);
      if (!oldParent || !validatedParents.has(oldParent,)) { continue; }
      const newParent = locationIdMap.get(oldParent,);
      const oldId = str(row, "id",);
      const newId = oldId ? locationIdMap.get(oldId,) : undefined;
      if (newParent && newId) {
        await trx
          .updateTable("locations",)
          .set({ parent_location_id: newParent, },)
          .where("id", "=", newId,)
          .execute();
      }
    }

    // ── world_lore_entries ─────────────────────────────────────
    for (const row of rowsOf(bundle.world_lore_entries,)) {
      const entryId = uid();
      await trx.insertInto("world_lore_entries",).values(
        {
          id: entryId,
          world_id: worldId,
          name: strOrNull(row, "name",),
          content: str(row, "content",) ?? "",
          keys: str(row, "keys",) ?? "[]",
          secondary_keys: strOrNull(row, "secondary_keys",),
          selective: num(row, "selective",) ?? 0,
          case_sensitive: num(row, "case_sensitive",) ?? 0,
          enabled: enumOr(row.enabled, LoreEntryStatus, "lore.enabled", LoreEntryStatus.Enabled,),
          constant: num(row, "constant",) ?? 0,
          position: enumOr(row.position, LorePosition, "lore.position", LorePosition.InChar,),
          insertion_order: num(row, "insertion_order",) ?? 0,
          priority: num(row, "priority",) ?? 0,
          comment: strOrNull(row, "comment",),
          sort_order: num(row, "sort_order",) ?? 0,
          cooldown_seconds: num(row, "cooldown_seconds",) ?? 0,
          last_activated: strOrNull(row, "last_activated",),
          audience_scope: remapAudienceScope(strOrNull(row, "audience_scope",), locationIdMap,),
        } satisfies Insertable<WorldLoreEntries>,
      ).execute();

      // Blind token tier (no-op unless ENABLE_TOKEN_INDEXING=1; fail-open;
      // rows roll back with the import transaction on failure).
      await indexWorldLoreSearchTokens(trx, { entryId, },);

      counts.world_lore_entries++;
    }

    // ── quests + quest_progress ────────────────────────────────
    const questRows = rowsOf(bundle.quests,);
    // Pre-assign every quest id so rewards can reference quests that appear
    // later in the bundle before any quest row is inserted.
    const questIdMap = new Map<string, string>();
    const mappedQuests = questRows.map((row,) => {
      const id = uid();
      const oldId = str(row, "id",);
      if (oldId) { questIdMap.set(oldId, id,); }
      return { row, id, };
    },);

    for (const { row, id: newId, } of mappedQuests) {
      // Remap through the location id map; null when the referenced location
      // is not part of the bundle — OLD ids cannot exist in the fresh world,
      // so a raw copy would violate the quests FK and abort the whole import
      // transaction (BUG-world-import-quest-time-location-id).
      const oldTimeLocationId = strOrNull(row, "time_location_id",);
      const timeLocationId = oldTimeLocationId
        ? locationIdMap.get(oldTimeLocationId,) ?? null
        : null;

      await trx.insertInto("quests",).values(
        {
          id: newId,
          world_id: worldId,
          creator_id: userId,
          name: str(row, "name",) ?? "Quest",
          description: strOrNull(row, "description",),
          type: enumOr(row.type, QuestType, "quest.type", QuestType.Discovery,),
          status: enumOr(row.status, QuestStatus, "quest.status", QuestStatus.Active,),
          priority: num(row, "priority",) ?? 0,
          config: str(row, "config",) ?? "{}",
          progress: num(row, "progress",) ?? 0,
          target: num(row, "target",) ?? 1,
          start_time: strOrNull(row, "start_time",),
          deadline: strOrNull(row, "deadline",),
          time_location_id: timeLocationId,
          rewards: remapQuestRewards(str(row, "rewards",) ?? "[]", questIdMap,),
          narrative_hooks: str(row, "narrative_hooks",) ?? "[]",
          completed_at: strOrNull(row, "completed_at",),
        } satisfies Insertable<Quests>,
      ).execute();

      counts.quests++;
    }

    // ── world_states ───────────────────────────────────────────
    for (const row of rowsOf(bundle.world_states,)) {
      await trx.insertInto("world_states",).values(
        {
          id: uid(),
          world_id: worldId,
          snapshot: str(row, "snapshot",) ?? "{}",
          trigger_message_id: null,
          trigger_turn_id: null,
          description: strOrNull(row, "description",),
        } satisfies Insertable<WorldStates>,
      ).execute();

      counts.world_states++;
    }

    // ── location_states ────────────────────────────────────────
    for (const row of rowsOf(bundle.location_states,)) {
      const locOld = str(row, "location_id",);
      const locNew = locOld ? locationIdMap.get(locOld,) : undefined;
      if (!locNew) { continue; } // orphaned state without a location
      await trx.insertInto("location_states",).values(
        {
          id: uid(),
          location_id: locNew,
          world_id: worldId,
          description_override: strOrNull(row, "description_override",),
          atmosphere: strOrNull(row, "atmosphere",),
          npcs_present: str(row, "npcs_present",) ?? "[]",
          items_available: str(row, "items_available",) ?? "[]",
          time_of_day: strOrNull(row, "time_of_day",),
          weather: strOrNull(row, "weather",),
          hazards: str(row, "hazards",) ?? "[]",
        } satisfies Insertable<LocationStates>,
      ).execute();

      counts.location_states++;
    }

    return { worldId, counts, };
  },);
}

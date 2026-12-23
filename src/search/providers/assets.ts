// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 762
// Cohesive asset-tier provider: exact + fuzzy share one visibility model and row shaping.
/**
 * Asset tier providers — `exact` lookup and `fuzzy` relevance ranking.
 *
 * No FTS table covers assets, so `fuzzy` fetches the viewer's visible
 * candidate set (same `visibleGalleryAssetFilter` model as the gallery grid
 * and `listAssets`: public, owned, shared, or inherited from a public
 * character — admins see all) and ranks in memory with the shared
 * `fuzzyScore` baseline. The candidate set is capped so thousand-asset
 * libraries cannot blow the request budget; the gallery search endpoint
 * pages over these ranked hits. DSL predicates are pushed into SQL before
 * the cap so filtered searches can reach past the newest 2000 rows.
 */
import { type Kysely, type RawBuilder, sql, } from "kysely";
import { visibleGalleryAssetFilter, } from "../../assets/service/read";
import { normalizeTag, } from "../../assets/service/tags-query";
import type { DB, } from "../../db";
import { AssetLinkEntity, AssetType, } from "../../db/enums";
import { can, } from "../../users/permissions";
import { DSL_FIELDS, type DslClause, type DslNotice, type DslOperator, } from "../dsl";
import { escapeLike, } from "../query";
import { fuzzyScore, } from "../rank";
import type { SearchHit, SearchScope, TierProvider, } from "../types";

/** Upper bound on candidates pulled for in-memory ranking. */
export const ASSET_FUZZY_CANDIDATE_CAP = 2000;

/** Cap on DSL name-resolution id lists (unbounded %LIKE% scans). */
const DSL_RESOLVE_CAP = 100;

/** Code-point string compare (deterministic sort tiebreaks). */
function cmpStr(a: string, b: string,): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Payload carried on asset hits. */
export interface AssetHit {
  /** assets.id. */
  assetId: string;
  /** Original file name (ranked). */
  filename: string;
  /** Author-provided description (ranked). */
  altText: string | null;
  /** image, audio, video, … */
  assetType: string;
  /** MIME type. */
  mimeType: string;
  /** public, private, shared. */
  visibility: string;
  /** U15 FE density (route exposes DSL-mode only). */
  width: number | null;
  height: number | null;
}

type AssetTextField = "type" | "mime" | "filename" | "ext" | "caption" | "license" | "hash" | "visibility" | "tag";

/** One compiled asset DSL predicate, after name/id resolution. */
export type AssetDslCondition =
  | { field: "text"; column: AssetTextField; value: string; negated: boolean }
  | {
    field: "number";
    column: "width" | "height" | "size_bytes" | "duration_secs";
    operator: DslOperator;
    values: number[];
    negated: boolean;
  }
  | { field: "dims"; width: number; height: number; negated: boolean }
  | { field: "aspect"; operator: DslOperator; values: number[]; negated: boolean }
  | { field: "created"; operator: DslOperator; values: string[]; negated: boolean }
  | { field: "archived"; value: boolean; negated: boolean }
  | { field: "owner"; ids: string[]; negated: boolean }
  | { field: "belongs-to"; entityType: string; ids: string[]; negated: boolean }
  | { field: "co-linked"; assetIds: string[]; negated: boolean }
  | { field: "never" };

/** Compiled asset DSL filters, ready for the provider pushdown. */
export interface AssetDslFilter {
  conditions: AssetDslCondition[];
}

interface AssetRow {
  id: string;
  filename: string;
  alt_text: string | null;
  asset_type: string;
  mime_type: string;
  visibility: string;
  width: number | null;
  height: number | null;
  created_at: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ASSET_LINK_ENTITIES = new Set<string>(Object.values(AssetLinkEntity,),);
const SQL_OPERATORS: Record<Exclude<DslOperator, "eq" | "range">, string> = {
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
};

function toHit(row: AssetRow, score: number, source: SearchHit["source"],): SearchHit<AssetHit> {
  return {
    id: row.id,
    score,
    source,
    payload: {
      assetId: row.id,
      filename: row.filename,
      altText: row.alt_text,
      assetType: row.asset_type,
      mimeType: row.mime_type,
      visibility: row.visibility,
      width: row.width,
      height: row.height,
    },
  };
}

function assetTypeFilter(value: unknown,): AssetType | null {
  if (typeof value !== "string") { return null; }
  if (!(Object.values(AssetType,) as readonly string[]).includes(value,)) { return null; }
  return value as AssetType;
}

function assetDslFilter(value: unknown,): AssetDslFilter | undefined {
  if (typeof value !== "object" || value === null || !("conditions" in value)) { return undefined; }
  if (!Array.isArray(value.conditions,)) { return undefined; }
  return { conditions: value.conditions as AssetDslCondition[], };
}

function negatePredicate(predicate: RawBuilder<boolean>, negated: boolean,): RawBuilder<boolean> {
  return negated ? sql<boolean>`NOT COALESCE((${predicate}), 0)` : predicate;
}

function likePattern(value: string,): string {
  return `%${escapeLike(value,)}%`;
}

function sqlIdList(ids: string[],): RawBuilder<unknown> {
  return sql.join(ids.map((id,) => sql`${id}`), sql`, `,);
}

function compareSql(operator: DslOperator, values: (number | string)[],): RawBuilder<boolean> | null {
  if (values.length === 0) { return null; }
  const first = values[0]!;
  if (operator === "eq") { return sql<boolean>`= ${first}`; }
  if (operator === "range" && values.length > 1) {
    return sql<boolean>`BETWEEN ${first} AND ${values[1]!}`;
  }

  const op = SQL_OPERATORS[operator as Exclude<DslOperator, "eq" | "range">];
  return op === undefined ? null : sql<boolean>`${sql.raw(op,)} ${first}`;
}

function numericPredicate(column: string, operator: DslOperator, values: number[],): RawBuilder<boolean> {
  const ref = sql.ref(column,);
  if (operator === "eq") { return sql<boolean>`${ref} = ${values[0] ?? 0}`; }
  if (operator === "range") { return sql<boolean>`${ref} >= ${values[0] ?? 0} AND ${ref} <= ${values[1] ?? 0}`; }
  return sql<boolean>`${ref} ${sql.raw(SQL_OPERATORS[operator as Exclude<DslOperator, "eq" | "range">],)} ${
    values[0] ?? 0
  }`;
}

function datePredicate(column: string, operator: DslOperator, values: string[],): RawBuilder<boolean> {
  const expr = sql<string>`substr(${sql.ref(column,)}, 1, 10)`;
  const first = values[0] ?? "";
  switch (operator) {
    case "eq":
      return sql<boolean>`${expr} = ${first}`;
    case "gt":
      return sql<boolean>`${expr} > ${first}`;
    case "gte":
      return sql<boolean>`${expr} >= ${first}`;
    case "lt":
      return sql<boolean>`${expr} < ${first}`;
    case "lte":
      return sql<boolean>`${expr} <= ${first}`;
    case "range":
      return sql<boolean>`${expr} >= ${first} AND ${expr} <= ${values[1] ?? ""}`;
  }

  return sql<boolean>`1 = 0`;
}

function textPredicate(column: AssetTextField, value: string,): RawBuilder<boolean> {
  switch (column) {
    case "type":
      return sql<boolean>`assets.asset_type = ${value.toLowerCase()}`;
    case "visibility":
      return sql<boolean>`assets.visibility = ${value.toLowerCase()}`;
    case "mime":
      return sql<boolean>`assets.mime_type LIKE ${`${escapeLike(value,)}%`} ESCAPE '\\'`;
    case "ext":
      return sql<boolean>`assets.filename LIKE ${`%.${escapeLike(value.replace(/^\.+/, "",),)}`} ESCAPE '\\'`;
    case "filename":
      return sql<boolean>`assets.filename LIKE ${likePattern(value,)} ESCAPE '\\'`;
    case "caption":
      return sql<boolean>`assets.alt_text LIKE ${likePattern(value,)} ESCAPE '\\'`;
    case "license":
      return sql<boolean>`assets.license LIKE ${likePattern(value,)} ESCAPE '\\'`;
    case "hash":
      return sql<boolean>`(assets.content_hash = ${value} OR assets.phash = ${value})`;
    case "tag":
      return sql<boolean>`1 = 0`;
  }
}

function textConditionPredicate(column: AssetTextField, value: string, userId: string | null,): RawBuilder<boolean> {
  if (column !== "tag") { return textPredicate(column, value,); }
  return sql<boolean>`EXISTS (
    SELECT 1 FROM asset_tags dsl_tag
    WHERE dsl_tag.asset_id = assets.id
      AND LOWER(TRIM(dsl_tag.tag)) = ${value}
      AND (dsl_tag.scope = 'global' OR (dsl_tag.scope = 'user' AND dsl_tag.owner_id = ${userId ?? ""}))
  )`;
}

/** Build SQL predicates for compiled asset DSL conditions (pre-cap pushdown). */
export function buildAssetDslPredicates(filter: AssetDslFilter, userId: string | null,): RawBuilder<boolean>[] {
  const predicates: RawBuilder<boolean>[] = [];
  for (const condition of filter.conditions) {
    let predicate: RawBuilder<boolean>;
    switch (condition.field) {
      case "text":
        predicate = textConditionPredicate(condition.column, condition.value, userId,);
        break;
      case "number":
        predicate = numericPredicate(condition.column, condition.operator, condition.values,);
        break;
      case "dims":
        predicate = sql<boolean>`(assets.width = ${condition.width} AND assets.height = ${condition.height})`;
        break;
      case "aspect": {
        const ratio = sql<number>`(CAST(assets.width AS REAL) / NULLIF(assets.height, 0))`;
        const cmp = compareSql(condition.operator, condition.values,);
        predicate = cmp === null
          ? sql<boolean>`1 = 0`
          : sql<
            boolean
          >`(assets.width IS NOT NULL AND assets.height IS NOT NULL AND assets.height != 0 AND ${ratio} ${cmp})`;

        break;
      }

      case "created":
        predicate = datePredicate("assets.created_at", condition.operator, condition.values,);
        break;
      case "archived":
        predicate = condition.value
          ? sql<boolean>`assets.archived_at IS NOT NULL`
          : sql<boolean>`assets.archived_at IS NULL`;

        break;
      case "owner":
        predicate = sql<boolean>`assets.owner_id IN (${sqlIdList(condition.ids,)})`;
        break;
      case "belongs-to":
        predicate = sql<boolean>`EXISTS (
          SELECT 1 FROM asset_links dsl_link
          WHERE dsl_link.asset_id = assets.id
            AND dsl_link.archived_at IS NULL
            AND dsl_link.entity_type = ${condition.entityType}
            AND dsl_link.entity_id IN (${sqlIdList(condition.ids,)})
        )`;

        break;
      case "co-linked":
        predicate = sql<boolean>`EXISTS (
          SELECT 1 FROM asset_links dsl_target
          JOIN asset_links dsl_co
            ON dsl_co.entity_type = dsl_target.entity_type
           AND dsl_co.entity_id = dsl_target.entity_id
          WHERE dsl_target.asset_id IN (${sqlIdList(condition.assetIds,)})
            AND dsl_target.archived_at IS NULL
            AND dsl_co.archived_at IS NULL
            AND dsl_co.asset_id != dsl_target.asset_id
            AND dsl_co.asset_id = assets.id
        )`;

        break;
      case "never":
        predicate = sql<boolean>`1 = 0`;
        break;
    }

    predicates.push(negatePredicate(predicate, condition.field === "never" ? false : condition.negated,),);
  }

  return predicates;
}

function hasArchivedReinclusion(filter: AssetDslFilter,): boolean {
  return filter.conditions.some((condition,) =>
    condition.field === "archived" &&
    ((condition.value && !condition.negated) || (!condition.value && condition.negated))
  );
}

function splitEntityTarget(value: string,): { entityType: string; target: string } | null {
  const match = /^([a-z_]+)[:=]([\s\S]+)$/.exec(value,);
  if (match === null) { return null; }
  return { entityType: match[1]!, target: match[2]!, };
}

function visibleWorldsWhere(userId: string | null,): RawBuilder<boolean> {
  if (userId === null) { return sql<boolean>`worlds.visibility = 'public'`; }
  return sql<boolean>`(
    worlds.owner_id = ${userId}
    OR worlds.visibility = 'public'
    OR EXISTS (
      SELECT 1 FROM world_members wm
      JOIN actors wm_actor ON wm_actor.id = wm.actor_id
      WHERE wm.world_id = worlds.id AND (wm_actor.user_id = ${userId} OR wm_actor.owner_id = ${userId})
    )
  )`;
}

async function resolveAssetOwnerIds(
  database: Kysely<DB>,
  userId: string | null,
  value: string,
  isAdmin: boolean,
): Promise<string[]> {
  if (value === "me") { return userId === null ? [] : [userId,]; }
  let qb = database
    .selectFrom("assets",)
    .select("assets.owner_id as ownerId",)
    .distinct()
    .where(
      sql<boolean>`assets.owner_id = ${value} OR assets.owner_id IN (SELECT id FROM users WHERE username = ${value})`,
    );

  if (!isAdmin) { qb = qb.where((eb,) => visibleGalleryAssetFilter(eb, userId,)); }
  const rows = await qb.execute();
  return rows.map((row,) => row.ownerId);
}

async function resolveAssetIds(
  database: Kysely<DB>,
  target: string,
  userId: string | null,
  isAdmin: boolean,
): Promise<string[]> {
  let qb = database
    .selectFrom("assets",)
    .select("assets.id as id",)
    .where(sql<boolean>`(assets.id = ${target} OR assets.filename LIKE ${likePattern(target,)} ESCAPE '\\')`,)
    .where("assets.archived_at", "is", null,);

  if (!isAdmin) { qb = qb.where((eb,) => visibleGalleryAssetFilter(eb, userId,)); }
  const rows = await qb.limit(DSL_RESOLVE_CAP,).execute();
  return rows.map((row,) => row.id);
}

async function resolveLinkEntityIds(
  database: Kysely<DB>,
  entityType: string,
  target: string,
  userId: string | null,
  isAdmin: boolean,
): Promise<string[]> {
  const targetLike = likePattern(target,);
  switch (entityType) {
    case AssetLinkEntity.Chat: {
      if (userId === null && !isAdmin) { return []; }
      const visibility = isAdmin
        ? sql<boolean>`1 = 1`
        : sql<boolean>`(
          EXISTS (SELECT 1 FROM chat_participants cp WHERE cp.chat_id = chats.id AND cp.actor_id = ${userId})
          OR chats.created_by = ${userId}
          OR EXISTS (SELECT 1 FROM chat_owners co WHERE co.chat_id = chats.id AND co.user_id = ${userId})
        )`;

      const rows = await database.selectFrom("chats",).select("chats.id as id",)
        .where(visibility,).where(sql<boolean>`chats.id = ${target} OR chats.name LIKE ${targetLike} ESCAPE '\\'`,)
        .limit(DSL_RESOLVE_CAP,).execute();

      return rows.map((row,) => row.id);
    }

    case AssetLinkEntity.Actor: {
      const visibility = isAdmin
        ? sql<boolean>`1 = 1`
        : sql<boolean>`(actors.visibility = 'public' OR actors.user_id = ${userId ?? ""} OR actors.owner_id = ${
          userId ?? ""
        })`;

      const rows = await database.selectFrom("actors",).select("actors.id as id",)
        .where(visibility,).where(
          sql<boolean>`actors.id = ${target} OR actors.display_name LIKE ${targetLike} ESCAPE '\\'`,
        )
        .limit(DSL_RESOLVE_CAP,).execute();

      return rows.map((row,) => row.id);
    }

    case AssetLinkEntity.Character: {
      if (userId === null && !isAdmin) { return []; }
      const charRows = isAdmin
        ? await database.selectFrom("characters",).select("characters.id as id",)
          .where(sql<boolean>`characters.id = ${target} OR characters.name LIKE ${targetLike} ESCAPE '\\'`,).limit(
            DSL_RESOLVE_CAP,
          ).execute()
        : await database.selectFrom("characters",).select("characters.id as id",)
          .where("characters.owner_id", "=", userId!,)
          .where(sql<boolean>`characters.id = ${target} OR characters.name LIKE ${targetLike} ESCAPE '\\'`,).limit(
            DSL_RESOLVE_CAP,
          ).execute();

      const actorRows = isAdmin
        ? await database.selectFrom("actors",).select("actors.id as id",)
          .where("actors.actor_type", "=", "character",)
          .where(sql<boolean>`actors.id = ${target} OR actors.display_name LIKE ${targetLike} ESCAPE '\\'`,).limit(
            DSL_RESOLVE_CAP,
          ).execute()
        : await database.selectFrom("actors",).select("actors.id as id",)
          .where("actors.actor_type", "=", "character",)
          .where(
            sql<boolean>`(actors.visibility = 'public' OR actors.user_id = ${userId} OR actors.owner_id = ${userId})`,
          )
          .where(sql<boolean>`actors.id = ${target} OR actors.display_name LIKE ${targetLike} ESCAPE '\\'`,).limit(
            DSL_RESOLVE_CAP,
          ).execute();

      return [...new Set([...charRows.map((r,) => r.id), ...actorRows.map((r,) => r.id),],),];
    }

    case AssetLinkEntity.World: {
      const worldVisibility = isAdmin ? sql<boolean>`1 = 1` : visibleWorldsWhere(userId,);
      const rows = await database.selectFrom("worlds",).select("worlds.id as id",)
        .where(worldVisibility,)
        .where(sql<boolean>`worlds.id = ${target} OR worlds.name LIKE ${targetLike} ESCAPE '\\'`,).limit(
          DSL_RESOLVE_CAP,
        ).execute();

      return rows.map((row,) => row.id);
    }

    case AssetLinkEntity.Item: {
      const worldVisibility = isAdmin ? sql<boolean>`1 = 1` : visibleWorldsWhere(userId,);
      const rows = await database.selectFrom("items",).select("items.id as id",)
        .where(sql<boolean>`items.world_id IN (SELECT worlds.id FROM worlds WHERE ${worldVisibility})`,)
        .where(sql<boolean>`items.id = ${target} OR items.name LIKE ${targetLike} ESCAPE '\\'`,).limit(DSL_RESOLVE_CAP,)
        .execute();

      return rows.map((row,) => row.id);
    }

    case AssetLinkEntity.Quest: {
      const worldVisibility = isAdmin ? sql<boolean>`1 = 1` : visibleWorldsWhere(userId,);
      const rows = await database.selectFrom("quests",).select("quests.id as id",)
        .where(sql<boolean>`quests.world_id IN (SELECT worlds.id FROM worlds WHERE ${worldVisibility})`,)
        .where(sql<boolean>`quests.id = ${target} OR quests.name LIKE ${targetLike} ESCAPE '\\'`,).limit(
          DSL_RESOLVE_CAP,
        ).execute();

      return rows.map((row,) => row.id);
    }

    case AssetLinkEntity.Location: {
      const worldVisibility = isAdmin ? sql<boolean>`1 = 1` : visibleWorldsWhere(userId,);
      const rows = await database.selectFrom("locations",).select("locations.id as id",)
        .where(sql<boolean>`locations.world_id IN (SELECT worlds.id FROM worlds WHERE ${worldVisibility})`,)
        .where(sql<boolean>`locations.id = ${target} OR locations.name LIKE ${targetLike} ESCAPE '\\'`,).limit(
          DSL_RESOLVE_CAP,
        ).execute();

      return rows.map((row,) => row.id);
    }

    case AssetLinkEntity.Memory: {
      if (!UUID_RE.test(target,)) { return []; }
      const rows = await database.selectFrom("actor_memories",).select("actor_memories.id as id",)
        .where("actor_memories.id", "=", target,)
        .where(sql<boolean>`(
          actor_memories.user_id = ${userId ?? ""}
          OR EXISTS (SELECT 1 FROM actors am WHERE am.id = actor_memories.actor_id
            AND (am.visibility = 'public' OR am.user_id = ${userId ?? ""} OR am.owner_id = ${userId ?? ""}))
        )`,)
        .execute();

      return rows.map((row,) => row.id);
    }

    case AssetLinkEntity.Message: {
      if (!UUID_RE.test(target,)) { return []; }
      const rows = await database.selectFrom("messages",).select("messages.id as id",)
        .innerJoin("chats", "chats.id", "messages.chat_id",)
        .where("messages.id", "=", target,)
        .where(sql<boolean>`(
          chats.id IN (SELECT chat_id FROM chat_participants WHERE actor_id = ${userId ?? ""})
          OR chats.created_by = ${userId ?? ""}
          OR chats.id IN (SELECT chat_id FROM chat_owners WHERE user_id = ${userId ?? ""})
        )`,)
        .execute();

      return rows.map((row,) => row.id);
    }

    case AssetLinkEntity.Asset:
      return resolveAssetIds(database, target, userId, isAdmin,);
    case AssetLinkEntity.Scenario: {
      const rows = await database.selectFrom("scenarios",).select("scenarios.id as id",)
        .where("scenarios.owner_id", "=", userId ?? "",)
        .where(sql<boolean>`scenarios.id = ${target} OR scenarios.title LIKE ${targetLike} ESCAPE '\\'`,).limit(
          DSL_RESOLVE_CAP,
        ).execute();

      return rows.map((row,) => row.id);
    }

    case AssetLinkEntity.Scene: {
      if (!UUID_RE.test(target,)) { return []; }
      const rows = await database.selectFrom("scenario_scenes",)
        .innerJoin("scenarios", "scenarios.id", "scenario_scenes.scenario_id",)
        .select("scenario_scenes.id as id",)
        .where("scenarios.owner_id", "=", userId ?? "",)
        .where("scenario_scenes.id", "=", target,).execute();

      return rows.map((row,) => row.id);
    }

    case AssetLinkEntity.Shot: {
      if (!UUID_RE.test(target,)) { return []; }
      const rows = await database.selectFrom("scenario_shots",)
        .innerJoin("scenario_scenes", "scenario_scenes.id", "scenario_shots.scene_id",)
        .innerJoin("scenarios", "scenarios.id", "scenario_scenes.scenario_id",)
        .select("scenario_shots.id as id",)
        .where("scenarios.owner_id", "=", userId ?? "",)
        .where("scenario_shots.id", "=", target,).execute();

      return rows.map((row,) => row.id);
    }

    default:
      return [];
  }
}

/**
 * Compile parsed asset DSL clauses into a typed pushdown filter.
 * Unresolved names/ids produce an `unresolved-value` notice and an
 * unsatisfiable predicate; no existence oracle is exposed.
 * @param database - typed Kysely instance
 * @param clauses - parsed DSL clauses
 * @param userId - caller id (null for anonymous)
 * @param isAdmin - admin bypass for visibility-scoped resolution
 * @returns compiled filter + additive notices
 */
export async function compileAssetClauses(
  database: Kysely<DB>,
  clauses: DslClause[],
  userId: string | null,
  isAdmin = false,
): Promise<{ filter: AssetDslFilter; notices: DslNotice[] }> {
  const conditions: AssetDslCondition[] = [];
  const notices: DslNotice[] = [];
  const unresolved = (field: string,): void => {
    notices.push({ code: "unresolved-value", field, surface: "assets", },);
    conditions.push({ field: "never", },);
  };

  for (const clause of clauses) {
    if (clause.field === "in") { continue; }
    const support = DSL_FIELDS[clause.field]?.surfaces.assets;
    if (support === undefined || support.status === "missing") { continue; }
    const value = clause.values[0]?.raw ?? "";
    switch (clause.field) {
      case "type":
      case "mime":
      case "filename":
      case "ext":
      case "caption":
      case "license":
      case "hash":
      case "visibility":
        conditions.push({ field: "text", column: clause.field, value, negated: clause.negated, },);
        break;
      case "tag":
        conditions.push({ field: "text", column: "tag", value: normalizeTag(value,), negated: clause.negated, },);
        break;
      case "width":
      case "height":
      case "size":
      case "duration": {
        const column = clause.field === "size"
          ? "size_bytes"
          : clause.field === "duration"
          ? "duration_secs"
          : clause.field;

        const numbers = clause.values.map((v,) => v.number).filter((n,): n is number => n !== undefined);
        if (numbers.length === 0) {
          unresolved(clause.field,);
          break;
        }

        conditions.push({
          field: "number",
          column,
          operator: clause.operator,
          values: numbers,
          negated: clause.negated,
        },);

        break;
      }

      case "dims": {
        const match = /^(\d+)x(\d+)$/.exec(value,);
        if (match === null) {
          unresolved(clause.field,);
          break;
        }

        conditions.push({
          field: "dims",
          width: Number(match[1],),
          height: Number(match[2],),
          negated: clause.negated,
        },);

        break;
      }

      case "aspect": {
        const numbers = clause.values.map((v,) => v.number).filter((n,): n is number => n !== undefined);
        if (numbers.length === 0) {
          unresolved(clause.field,);
          break;
        }

        conditions.push({ field: "aspect", operator: clause.operator, values: numbers, negated: clause.negated, },);
        break;
      }

      case "created": {
        const dates = clause.values.map((v,) => v.date ?? v.raw).filter((d,) => d !== "");
        if (dates.length === 0) {
          unresolved(clause.field,);
          break;
        }

        conditions.push({ field: "created", operator: clause.operator, values: dates, negated: clause.negated, },);
        break;
      }

      case "archived": {
        if (value !== "true" && value !== "false") {
          unresolved(clause.field,);
          break;
        }

        conditions.push({ field: "archived", value: value === "true", negated: clause.negated, },);
        break;
      }

      case "owner":
      case "created-by": {
        const ids = await resolveAssetOwnerIds(database, userId, value, isAdmin,);
        if (ids.length === 0) {
          unresolved(clause.field,);
          break;
        }

        conditions.push({ field: "owner", ids, negated: clause.negated, },);
        break;
      }

      case "belongs-to": {
        const parsed = splitEntityTarget(value,);
        if (parsed === null || !ASSET_LINK_ENTITIES.has(parsed.entityType,)) {
          unresolved(clause.field,);
          break;
        }

        const ids = await resolveLinkEntityIds(database, parsed.entityType, parsed.target, userId, isAdmin,);
        if (ids.length === 0) {
          unresolved(clause.field,);
          break;
        }

        conditions.push({ field: "belongs-to", entityType: parsed.entityType, ids, negated: clause.negated, },);
        break;
      }

      case "co-linked": {
        const ids = await resolveAssetIds(database, value, userId, isAdmin,);
        if (ids.length === 0) {
          unresolved(clause.field,);
          break;
        }

        conditions.push({ field: "co-linked", assetIds: ids, negated: clause.negated, },);
        break;
      }

      default:
        break;
    }
  }

  return { filter: { conditions, }, notices, };
}

/** Options for {@link createAssetProviders}. */
export interface AssetProviderOptions {
  /** U15/P-5 sort: "score" (default), "newest" (created desc, id desc), or "name" (filename asc, id asc). */
  sort?: "score" | "newest" | "name";
  /** U15 show-more offset (rows skipped after ordering). */
  offset?: number;
}

/** Columns every asset tier selects. */
const ASSET_SELECT = [
  "id",
  "filename",
  "alt_text",
  "asset_type",
  "mime_type",
  "visibility",
  "width",
  "height",
  "created_at",
] as const;

/**
 * Filtered-assets base query shared by the fuzzy tier and the U15
 * count, so counts can never diverge from hits predicates (archived
 * exclusion, DSL pushdown, gallery inheritance).
 * Caller applies select/order/limit.
 */
function filteredAssetsQuery(
  db: Kysely<DB>,
  args: {
    userId: string | null;
    admin: boolean;
    visibility?: "public" | "private" | "shared";
    assetType: AssetType | null;
    filter?: AssetDslFilter;
  },
) {
  let qb = db.selectFrom("assets",);
  if (!args.admin) { qb = qb.where((eb,) => visibleGalleryAssetFilter(eb, args.userId,)); }
  if (args.filter === undefined || !hasArchivedReinclusion(args.filter,)) {
    qb = qb.where("archived_at", "is", null,);
  }

  if (args.visibility !== undefined) { qb = qb.where("visibility", "=", args.visibility,); }
  if (args.assetType !== null) { qb = qb.where("asset_type", "=", args.assetType,); }
  if (args.filter !== undefined) {
    for (const predicate of buildAssetDslPredicates(args.filter, args.userId,)) { qb = qb.where(predicate,); }
  }

  return qb;
}

/**
 * Create DB-backed asset tier providers.
 * @param db - typed Kysely instance
 * @param userRole - viewer role for the admin bypass (null for anonymous)
 * @param opts - U15 sort/offset options
 * @returns exact/fuzzy providers for the service
 */
export function createAssetProviders(
  db: Kysely<DB>,
  userRole: string | null = null,
  opts?: AssetProviderOptions,
): { exact: TierProvider<AssetHit>; fuzzy: TierProvider<AssetHit> } {
  const exact: TierProvider<AssetHit> = async (query, scope,) => {
    if (scope.kind !== "assets") { return []; }
    const filter = assetDslFilter(query.filters?.assetDsl,);
    let qb = db
      .selectFrom("assets",)
      .select(ASSET_SELECT,)
      .where("id", "=", query.q,);

    if (!isAdmin(scope, userRole,)) {
      qb = qb.where((eb,) => visibleGalleryAssetFilter(eb, scope.userId,));
    }

    if (filter === undefined || !hasArchivedReinclusion(filter,)) {
      qb = qb.where("archived_at", "is", null,);
    }

    if (filter !== undefined) {
      for (const predicate of buildAssetDslPredicates(filter, scope.userId,)) { qb = qb.where(predicate,); }
    }

    const row = await qb.executeTakeFirst();
    if (row === undefined) { return []; }
    return [toHit(row, 1, "db",),];
  };

  const fuzzy: TierProvider<AssetHit> = async (query, scope,) => {
    if (scope.kind !== "assets") { return []; }
    const assetType = assetTypeFilter(query.filters?.assetType,);
    const filter = assetDslFilter(query.filters?.assetDsl,);
    const buildQuery = () =>
      filteredAssetsQuery(db, {
        userId: scope.userId,
        admin: isAdmin(scope, userRole,),
        visibility: scope.visibility,
        assetType,
        filter,
      },).select(ASSET_SELECT,);

    const topK = query.topK ?? 20;
    const minScore = query.minScore ?? 0;
    const offset = Math.max(0, Math.floor(opts?.offset ?? 0,),);
    if (query.q.trim() === "" && filter !== undefined) {
      if (minScore > 1) { return []; }
      const ordered = opts?.sort === "name"
        ? buildQuery().orderBy("filename", "asc",).orderBy("id", "asc",)
        : buildQuery().orderBy("created_at", "desc",).orderBy("id", "desc",);

      const rows = await ordered.limit(topK,).offset(offset,).execute();
      return rows.map((row,) => toHit(row, 1, "fuzzy",));
    }

    // Push the substring test into SQL before the candidate cap: fuzzyScore
    // > 0 is exactly a case-insensitive substring hit on
    // `filename || ' ' || alt_text` (see countAssetMatches), so the cap
    // now bounds *matching* rows newest-first instead of the newest rows
    // overall — older matches past the newest 2000 assets stay reachable,
    // and non-matching rows never materialise in JS. Scoring/sort below is
    // unchanged over the filtered subset.
    const pattern = `%${escapeLike(query.q.trim().toLowerCase(),)}%`;
    const rows = await buildQuery()
      .where(sql<boolean>`lower(filename || ' ' || coalesce(alt_text, '')) LIKE ${pattern} ESCAPE '\\'`,)
      .orderBy("created_at", "desc",)
      .limit(ASSET_FUZZY_CANDIDATE_CAP,)
      .execute();

    const entries = rows
      .map((row,) => ({ row, score: fuzzyScore(query.q, `${row.filename} ${row.alt_text ?? ""}`,), }))
      .filter((entry,) => entry.score > 0 && entry.score >= minScore);

    if (opts?.sort === "name") {
      entries.sort((a, b,) => cmpStr(a.row.filename, b.row.filename,) || cmpStr(a.row.id, b.row.id,));
    } else if (opts?.sort === "newest") {
      entries.sort((a, b,) => cmpStr(b.row.created_at, a.row.created_at,) || cmpStr(b.row.id, a.row.id,));
    } else {
      entries.sort((a, b,) => b.score - a.score);
    }

    return entries.slice(offset, offset + topK,).map((entry,) => toHit(entry.row, entry.score, "fuzzy",));
  };

  return { exact, fuzzy, };
}

function isAdmin(scope: Extract<SearchScope, { kind: "assets" }>, userRole: string | null,): boolean {
  return scope.isAdmin === true || can(userRole, "admin.character",);
}

/**
 * U15 count: filtered pre-limit total under the identical
 * visibility/DSL predicates as the fuzzy tier via the shared builder.
 * Term mode counts rows scoring > 0: fuzzyScore>0 is exactly a
 * case-insensitive substring hit on `filename || ' ' || alt_text`,
 * pushed to SQL so no candidate rows materialize in JS. Browse (empty
 * q with a DSL filter) counts every filtered row. ponytail: materializes
 * no rows but the DB still scans the filtered set for COUNT(*); pass
 * `cap` for hasMore-style early stop — returns at most cap+1 (sentinel:
 * > cap means more exist), never an exact total.
 * @param db - typed Kysely instance
 * @param opts - query text + scope + DSL filter + optional early-stop cap
 * @returns matching row count (or capped sentinel count when cap set)
 */
export async function countAssetMatches(
  db: Kysely<DB>,
  opts: {
    q: string;
    userId: string | null;
    userRole?: string | null;
    isAdmin?: boolean;
    visibility?: "public" | "private" | "shared";
    assetType?: string;
    dsl?: AssetDslFilter;
    cap?: number;
  },
): Promise<number> {
  const term = opts.q.trim();
  const browse = opts.dsl !== undefined && term === "";
  if (!browse && term === "") { return 0; }
  const admin = opts.isAdmin === true || can(opts.userRole ?? null, "admin.character",);
  let qb = filteredAssetsQuery(db, {
    userId: opts.userId,
    admin,
    visibility: opts.visibility,
    assetType: assetTypeFilter(opts.assetType,),
    filter: opts.dsl,
  },);

  if (!browse) {
    const pattern = `%${escapeLike(term.toLowerCase(),)}%`;
    qb = qb.where(
      sql`lower(filename || ' ' || coalesce(alt_text, '')) LIKE ${pattern} ESCAPE '\\'`.$castTo<boolean>(),
    );
  }

  if (opts.cap !== undefined) {
    const capped = await qb.clearSelect().select("id",).limit(Math.max(0, Math.floor(opts.cap,),) + 1,).execute();
    return capped.length;
  }

  const row = await qb.clearSelect().select(sql<number>`count(*)`.as("total",),).executeTakeFirst();
  return Number(row?.total ?? 0,);
}

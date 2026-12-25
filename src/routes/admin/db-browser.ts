// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Operator-approved (B4) read-only DB browser. Allowlisted tables only;
 * per-table explicit column subsets; no write route and no export path.
 *
 * GET /api/admin/db-browser/rows?table=…&limit=&offset=
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { SCHEMA, } from "../../db/schema-manifest";
import { redactCredentials, } from "../../integrations/secrets";
import { can, } from "../../users/permissions";
import { parseIntOr, } from "../../utils/parse-number";
import { ErrorResponse, } from "../../validation/schemas";
import { badRequestResponse, forbiddenResponse, jsonResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { AdminRouteOpts, } from "./types";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/**
 * Typed against `keyof DB` like the danger-zone table list: a typo is a
 * compile error. Sessions, users, credentials, config and prompt tables are
 * deliberately absent — broadening this list is a reviewable one-line change.
 */
const BROWSER_TABLES = ["worlds", "chats", "messages", "assets",] as const satisfies readonly (keyof DB)[];
type BrowserTable = (typeof BROWSER_TABLES)[number];
const BROWSER_TABLE_SET: ReadonlySet<string> = new Set(BROWSER_TABLES,);

/**
 * Positive column allowlist per table — new columns are invisible until
 * reviewed here, so a migration adding a secret column cannot expose it.
 * Free text (lore, rules, prompts, message content) and storage paths stay
 * out as well, not just credential columns.
 */
type VisibleColumns = { [T in BrowserTable]: readonly (keyof DB[T] & string)[] };
const VISIBLE_COLUMNS: VisibleColumns = {
  worlds: [
    "id",
    "owner_id",
    "name",
    "publication_status",
    "kind",
    "visibility",
    "nsfw_override",
    "rpg_enabled",
    "rpg_dice",
    "rpg_checks",
    "rpg_combat",
    "rpg_xp",
    "rpg_loot",
    "rpg_quests",
    "rpg_skills",
    "requires_stats",
    "content_version",
    "record_hash",
    "created_at",
    "updated_at",
  ],
  chats: [
    "id",
    "name",
    "type",
    "mode",
    "created_by",
    "world_id",
    "current_location_id",
    "parent_chat_id",
    "active_branch_id",
    "timeline_id",
    "is_pinned",
    "visibility",
    "thinking_visibility",
    "visible_message_count",
    "content_version",
    "record_hash",
    "created_at",
    "updated_at",
  ],
  messages: [
    "id",
    "chat_id",
    "actor_id",
    "parent_id",
    "role",
    "status",
    "visibility",
    "hidden_by",
    "token_count_prompt",
    "token_count_completion",
    "token_count_total",
    "token_cost",
    "generation_time_ms",
    "tokens_per_second",
    "created_at",
    "edited_at",
    "archived_at",
    "row_version",
    "content_version",
    "record_hash",
    "section_id",
    "continuation_index",
    "swipe_index",
  ],
  assets: [
    "id",
    "owner_id",
    "filename",
    "mime_type",
    "asset_type",
    "size_bytes",
    "width",
    "height",
    "duration_secs",
    "visibility",
    "encryption_tier",
    "alpha_status",
    "content_version",
    "record_hash",
    "created_at",
  ],
};

/** Belt-and-braces: reject allowlisted names that look credential-bearing. */
const SECRET_COLUMN =
  /(?:^|_)(?:secret|secret_hash|secrets|password|passphrase|api_key|api_key_encrypted|private_key|token|token_hash|encryption_secret|nonce|nonce_hash|value)$/;

/**
 * Intersect the explicit allowlist with the generated manifest so schema
 * drift fails closed instead of changing the response shape silently.
 * @param table - allowlisted table
 * @returns columns to select
 * @throws {Error} when the allowlist drifts from the schema manifest or names a secret column
 */
function columnsFor(table: BrowserTable,): readonly string[] {
  const allowed = VISIBLE_COLUMNS[table];
  const present = new Set(SCHEMA.columnsOf(table,),);
  const missing = allowed.filter((column,) => !present.has(column,));
  if (missing.length > 0 || allowed.some((column,) => SECRET_COLUMN.test(column,))) {
    throw new Error(`DB browser allowlist drift for ${table}`,);
  }

  return allowed;
}

const TABLE_COLUMNS: Record<BrowserTable, readonly string[]> = {
  worlds: columnsFor("worlds",),
  chats: columnsFor("chats",),
  messages: columnsFor("messages",),
  assets: columnsFor("assets",),
};

/** Config-driven table boundary: table/column names are allowlist members, never user input. */
type BrowserDb = Kysely<Record<string, Record<string, unknown>>>;

const BrowserQuery = t.Object({
  table: t.String({ minLength: 1, maxLength: 64, },),
  limit: t.Optional(t.String({ maxLength: 9, },),),
  offset: t.Optional(t.String({ maxLength: 9, },),),
},);

const BrowserResponse = t.Object({
  table: t.String(),
  columns: t.Array(t.String(),),
  rows: t.Array(t.Record(t.String(), t.Unknown(),),),
},);

/**
 * @param opts - database/config threaded like every admin plugin
 * @param prefix - mount prefix (production: `/api/v1`)
 * @returns the mounted read-only DB browser plugin
 */
export function dbBrowserRoutes(opts: AdminRouteOpts, prefix = "/api",): Elysia {
  const browserDb = opts.database as BrowserDb;

  return new Elysia({ name: "admin-db-browser", },).get(
    `${prefix}/admin/db-browser/rows`,
    async (ctx,) => {
      const auth = requestAuth(ctx,);
      const adminId = requireUserId(auth,);
      if (typeof adminId !== "string") { return adminId; }
      if (!can(auth.userRole, "admin.system",)) { return forbiddenResponse(); }

      const { table, } = ctx.query;
      if (!BROWSER_TABLE_SET.has(table,)) { return badRequestResponse("Table is not browsable",); }

      const limitRaw = ctx.query.limit;
      const offsetRaw = ctx.query.offset;
      if (limitRaw !== undefined && !/^\d{1,9}$/.test(limitRaw,)) {
        return badRequestResponse("Invalid limit",);
      }

      if (offsetRaw !== undefined && !/^\d{1,9}$/.test(offsetRaw,)) {
        return badRequestResponse("Invalid offset",);
      }

      const limit = limitRaw === undefined
        ? DEFAULT_LIMIT
        : Math.min(Math.max(parseIntOr(limitRaw, DEFAULT_LIMIT,), 1,), MAX_LIMIT,);

      const offset = offsetRaw === undefined
        ? 0
        : Math.min(parseIntOr(offsetRaw, 0,), MAX_LIMIT - limit,);

      const columns = TABLE_COLUMNS[table as BrowserTable];
      const rows = await browserDb
        .selectFrom(table,)
        .select([...columns,],)
        .orderBy(columns[0] ?? "id", "asc",)
        .limit(limit,)
        .offset(offset,)
        .execute();

      return jsonResponse({
        table,
        columns,
        rows: redactCredentials(rows,),
      },);
    },
    {
      query: BrowserQuery,
      response: {
        200: BrowserResponse,
        400: t.Object({ error: t.String(), },),
        401: t.Object({ error: t.String(), },),
        403: t.Object({ error: t.String(), },),
        422: ErrorResponse,
      },
      detail: {
        summary: "Browse an allowlisted database table",
        description:
          "Read-only, admin.system-gated row browser. `table` must be one of the code allowlist; columns are an explicit metadata-only subset. `?limit` defaults to 50 and is capped at 200; `?offset` is capped so at most 200 rows are reachable. No export path.",
        tags: ["Admin", "Database",],
      },
    },
  );
}

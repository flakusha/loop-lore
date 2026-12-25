// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * World Lore Entries Routes
 *
 * CRUD for per-world lorebook entries.
 * Uses custom ownership check via worlds table.
 */

import type { Elysia, } from "elysia";
import type { Db, } from "../db";
import { can, } from "../users/permissions";
import { createEntityRoutes, } from "./entity-routes";
import type { ConfigHandlerOpts, } from "./http-utils/handler-context";
import { loreEntryConfig, } from "./lore-entry-values";

/**
 * @param root0
 * @param root0.database
 * @param root0.parentId
 * @param root0._entityId
 * @param root0.userId
 * @param root0.userRole
 */
async function worldOwnershipCheck({
  database,
  parentId,
  userId,
  userRole,
  _entityId,
}: {
  database: Db;
  parentId: string;
  _entityId: string | null;
  userId: string | null;
  userRole: string | null;
},): Promise<boolean> {
  const db = database as any;
  const world = await db
    .selectFrom("worlds",)
    .select("owner_id",)
    .where("id", "=", parentId,)
    .executeTakeFirst();

  if (!world || (!can(userRole, "admin.world",) && world.owner_id !== userId)) { return false; }

  const entityId = _entityId;
  if (entityId) {
    const entry = await db
      .selectFrom("world_lore_entries",)
      .select("id",)
      .where("id", "=", entityId,)
      .where("world_id", "=", parentId,)
      .executeTakeFirst();

    return !!entry;
  }

  return true;
}

/**
 * @param opts
 * @param opts.database
 * @param opts.config
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function worldLoreEntriesRoutes(opts: ConfigHandlerOpts, prefix = "/api",): Elysia {
  return createEntityRoutes(
    loreEntryConfig({
      parentPrefix: "worlds",
      parentParam: "worldId",
      tableName: "world_lore_entries",
      parentFk: "world_id",
      ownershipTable: "worlds",
      ownershipFkColumn: "owner_id",
      checkOwnership: worldOwnershipCheck,
    },),
    opts,
    prefix,
  );
}

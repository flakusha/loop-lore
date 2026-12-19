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
import {
  rarityValue,
  revealConditionValue,
  validateRevealConditionWrite,
} from "./lore-entry-values";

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
    {
      parentPrefix: "worlds",
      parentParam: "worldId",
      entityPath: "lore-entries",
      entityName: "Lore entry",
      tableName: "world_lore_entries",
      parentFk: "world_id",
      ownershipTable: "worlds",
      ownershipFkColumn: "owner_id",
      orderBy: [
        { column: "sort_order", dir: "asc", },
        { column: "insertion_order", dir: "asc", },
      ],
      fieldMappings: {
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
        revealCondition: "reveal_condition",
        timelineId: "timeline_id",
        rarity: "rarity",
      },
      jsonFields: ["keys", "secondary_keys", "audience_scope",],
      valueTransforms: {
        revealCondition: revealConditionValue,
        rarity: rarityValue,
      },
      // Reject invalid reveal-condition JSON before it reaches the DB: the
      // lore section fails closed on such rows, so a typo would silently
      // hide the secret forever instead of surfacing as a broken prompt.
      writeGuard: async ({ body, },) => validateRevealConditionWrite(body,),
      defaults: {
        selective: 0,
        caseSensitive: 0,
        enabled: "enabled",
        constant: 0,
        position: "before_char",
        insertionOrder: 100,
        priority: 100,
        sortOrder: 0,
      },
      createRequired: ["content",],
      checkOwnership: worldOwnershipCheck,
    },
    opts,
    prefix,
  );
}

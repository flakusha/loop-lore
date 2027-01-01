// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Actor Lore Entries Routes
 *
 * CRUD for per-actor lorebook entries (character_book).
 */

import type { Elysia, } from "elysia";
import { createEntityRoutes, } from "./entity-routes";
import type { ConfigHandlerOpts, } from "./http-utils/handler-context";
import { loreEntryConfig, } from "./lore-entry-values";

/**
 * @param opts
 * @param opts.database
 * @param opts.config
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function actorLoreEntriesRoutes(opts: ConfigHandlerOpts, prefix = "/api",): Elysia {
  return createEntityRoutes(
    loreEntryConfig({
      parentPrefix: "actors",
      parentParam: "actorId",
      tableName: "actor_lore_entries",
      parentFk: "actor_id",
      ownershipTable: "actors",
      ownershipFkColumn: "user_id",
      extraFieldMappings: { worldId: "world_id", },
    },),
    opts,
    prefix,
  );
}

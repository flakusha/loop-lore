// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { storyItemDefinitionsRoutes, } from "./definitions";
import { storyItemGenerateRoutes, } from "./generate";
import { storyItemGeneratePreviewRoutes, } from "./generate-preview";
import { storyItemInstanceRoutes, } from "./instances";
import { storyItemPictureRoutes, } from "./pictures";
import { storyItemPlacementRoutes, } from "./review-placements";

/**
 * Story Items route module — barrel assembling the HTTP surface from domain
 * sub-plugins. Registration point/name (`story-items`) is preserved so the
 * `elysia-app.ts` wiring is unchanged.
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function storyItemsRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",): Elysia {
  return new Elysia({ name: "story-items", },)
    .use(storyItemInstanceRoutes({ database, }, prefix,),)
    .use(storyItemDefinitionsRoutes({ database, }, prefix,),)
    .use(storyItemGenerateRoutes({ database, }, prefix,),)
    .use(storyItemPictureRoutes({ database, }, prefix,),)
    .use(storyItemPlacementRoutes({ database, }, prefix,),)
    .use(storyItemGeneratePreviewRoutes({ database, }, prefix,),);
}

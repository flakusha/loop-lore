// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, } from "elysia";
import { safeJsonParse, } from "../../utils";
import { annotationRoutes, } from "./annotations";
import { autoTranslateRoutes, } from "./auto-translate";
import { batchRoutes, } from "./batch";
import { chatBranchRoutes, } from "./branches";
import { classifierTagRoutes, } from "./classifier-tags";
import { createRoutes, } from "./create";
import { entitySuggestionRoutes, } from "./entity-suggestions";
import { extrasRoutes, } from "./extras";
import { chatFilterRoutes, } from "./filters";
import { generateEntityRoutes, } from "./generate-entity";
import { chatImportRoutes, } from "./import";
import { listRoutes, } from "./list";
import { manageRoutes, } from "./manage";
import { moderationRoutes, } from "./moderation";
import { chatOwnerRoutes, } from "./owners";
import { ownershipRoutes, } from "./ownership";
import { participantRoutes, } from "./participants";
import { savedSearchRoutes, } from "./saved-searches";
import { sideChannelRoutes, } from "./side-channels";
import { partySplitRoutes, } from "./split";
import { templatesRoutes, } from "./templates";
import { turnOrderRoutes, } from "./turn-order";
import type { HandlerOpts, } from "./types";
import { vnChoiceRoutes, } from "./vn-choices";
import { vnQuestionRoutes, } from "./vn-questions";

/**
 * @param opts
 * @param prefix
 * @throws {Error}
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { get: { body: unknown; params: {}; query: { ...; }; headers: unknown; response: { ...; }; }; }; }; } & ... ...}
 */
export function chatsRoutes(opts: HandlerOpts, prefix = "/api",) {
  return (
    new Elysia({ name: "chats", },)
      .onParse(async (ctx: { request: Request; rawBodyText?: string }, contentType: string,) => {
        if (!contentType.includes("application/json",)) {
          return;
        }

        const text = await ctx.request.text();
        ctx.rawBodyText = text;
        const parsed = safeJsonParse(text,);
        if (!parsed.ok) { throw parsed.error; }
        return parsed.value;
      },)
      .use(listRoutes(opts, prefix,),)
      .use(chatFilterRoutes(opts, prefix,),)
      .use(savedSearchRoutes(opts, prefix,),)
      .use(createRoutes(opts, prefix,),)
      .use(chatImportRoutes(opts, prefix,),)
      .use(templatesRoutes(opts, prefix,),)
      .use(batchRoutes(opts, prefix,),)
      .use(autoTranslateRoutes(opts, prefix,),)
      .use(annotationRoutes(opts, prefix,),)
      .use(manageRoutes(opts, prefix,),)
      .use(moderationRoutes(opts, prefix,),)
      .use(participantRoutes(opts, prefix,),)
      .use(ownershipRoutes(opts, prefix,),)
      .use(chatOwnerRoutes(opts, prefix,),)
      .use(sideChannelRoutes(opts, prefix,),)
      .use(turnOrderRoutes(opts, prefix,),)
      .use(partySplitRoutes(opts, prefix,),)
      .use(chatBranchRoutes(opts, prefix,),)
      .use(vnChoiceRoutes(opts, prefix,),)
      .use(vnQuestionRoutes(opts, prefix,),)
      .use(extrasRoutes(opts, prefix,),)
      .use(generateEntityRoutes(opts, prefix,),)
      .use(entitySuggestionRoutes(opts, prefix,),)
      .use(classifierTagRoutes(opts, prefix,),)
  );
}

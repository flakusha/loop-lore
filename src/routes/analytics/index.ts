// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Conversation analytics route barrel (FEAT-059).
 *
 * Endpoints: per-chat detail, cross-chat overview, per-character comparison.
 * Query bodies live in the sibling modules to keep each file under the size gate.
 */
import { Elysia, } from "elysia";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import type { HandlerOpts as HandleOpts, } from "../http-utils/handler-context";
import { charactersHandler, } from "./characters";
import { chatDetailHandler, } from "./chats";
import { knowledgeGraphHandler, } from "./knowledge-graph";
import { overviewHandler, } from "./overview";
import { qualityHandler, } from "./quality";

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function analyticsRoutes({ database, }: HandleOpts, prefix = "/api",): Elysia {
  const hooks = { response: { 200: SuccessResponse, 401: ErrorResponse, 404: ErrorResponse, }, };

  return new Elysia({ name: "analytics", },)
    .get(
      `${prefix}/analytics/chats/:chatId`,
      (ctx,) => chatDetailHandler(database, ctx,),
      hooks,
    )
    .get(`${prefix}/analytics/overview`, (ctx,) => overviewHandler(database, ctx,), hooks,)
    .get(
      `${prefix}/analytics/characters`,
      (ctx,) => charactersHandler(database, ctx,),
      hooks,
    )
    .get(`${prefix}/analytics/quality`, (ctx,) => qualityHandler(database, ctx,), hooks,)
    .get(
      `${prefix}/memory/knowledge-graph`,
      (ctx,) => knowledgeGraphHandler(database, ctx,),
      hooks,
    );
}

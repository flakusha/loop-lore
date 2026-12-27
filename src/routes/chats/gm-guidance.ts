// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { checkChatSettingsAccess, updateGmGuidance, } from "../../chat/service";
import { ChatIdParams, ErrorResponse, GmGuidanceUpdateBody, } from "../../validation/schemas";
import {
  forbiddenResponse as forbidden,
  jsonResponse,
  notFoundResponse as notFound,
  requireUserId,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { HandlerOpts, } from "./types";

/**
 * GM-guidance routes — runtime human-GM narrative steering.
 *
 * `PUT /api/v1/chats/:id/gm-guidance` patches `gm_config.storyMode` /
 * `gm_config.gmGuidance` WITHOUT the online key-mechanic immutability guard, so
 * a Game Master can steer an in-progress story.
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { "gm-guidance": { ...; }; }; }; }; }, { ...; }, { ...; }>}
 */
export function gmGuidanceRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return new Elysia({ name: "chats-gm-guidance", },)
    .put(
      `${prefix}/chats/:id/gm-guidance`,
      async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
// hint: Logic changed on both sides. Requires understanding intent of each change.
        const userRole = requestAuth(ctx,).userRole;
        const id = (ctx.params as { id: string }).id;
        const body = ctx.body as typeof GmGuidanceUpdateBody.static;

        const access = await checkChatSettingsAccess(database, id, userId, userRole,);
        if (!access.ok) { return forbidden(); }

        const result = await updateGmGuidance(database, id, {
          storyMode: body.storyMode,
          gmGuidance: body.gmGuidance,
          pov: body.pov,
          verbosity: body.verbosity,
        },);

        if ("code" in result) {
          return notFound(result.message,);
        }

        return jsonResponse({ ok: true, },);
      },
      {
        body: GmGuidanceUpdateBody,
        params: ChatIdParams,
        response: {
          200: t.Object({ ok: t.Boolean(), },),
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
      },
    );
}

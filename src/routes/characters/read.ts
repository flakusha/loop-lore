// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { ContentRating, } from "../../db/enums";
import { canAccessNsfw, } from "../../middleware/nsfw-gate";
import { isNsfwRating, } from "../../middleware/nsfw-gate/constants";
import { can, } from "../../users/permissions";
import {
  ActorIdParams,
  ErrorResponse,
} from "../../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { nsfwAccessErrorResponse, toNsfwRouteAccessFailure, } from "../nsfw/shared";
import type { HandlerOpts, } from "./types";
import { readVoiceBinding, } from "./voice";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { actors: { ":actorId": { ...; }; }; }; }, { ...; }, { ...; }>}
 */
export function readRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;
  // Required config (see HandlerOpts); an absent NSFW section fails closed at
  // the gate instead of falling back to "allow".
  const nsfwConfig = opts.config;

  return new Elysia({ name: "characters-read", },)
    .get(
      `${prefix}/actors/:actorId`,
      async (ctx,) => {
        const { userId, userRole, t: tr, } = requestAuth(ctx,);
        const actor = await database
          .selectFrom("actors",)
          .selectAll()
          .where("id", "=", ctx.params.actorId,)
          .executeTakeFirst();

        if (!actor) {
          return jsonError({
            message: tr?.("characters.actorNotFound",) ?? "Actor not found",
            status: HttpStatus.NotFound,
          },);
        }

        // Solo role is admin-equivalent for own actors (instance owner)
        const isAdminOrSolo = can(userRole, "admin.character",);
        if (!isAdminOrSolo && actor.visibility !== "public" && actor.user_id !== userId) {
          return jsonError({
            message: tr?.("characters.actorNotFound",) ?? "Actor not found",
            status: HttpStatus.NotFound,
          },);
        }

        // NSFW rating gate (BUG-character-list-and-detail-expose-nsfw-rated-
        // characters-to-ga): a non-owner caller who fails the NSFW gate gets
        // exactly what the gated encounters detail route answers — 403
        // 'NSFW access denied: <reason>'. Owners and admins are unchanged;
        // only EXPLICIT nsfw_* ratings are gated.
        if (
          !isAdminOrSolo && actor.owner_id !== userId &&
          actor.content_rating !== null &&
          isNsfwRating(actor.content_rating as ContentRating,)
        ) {
          const gate = await canAccessNsfw(database, nsfwConfig, userId,);
          if (!gate.allowed) {
            return nsfwAccessErrorResponse(toNsfwRouteAccessFailure(gate.reason,),);
          }
        }

        // Voice description + the linked audio sample travel together so a
        // voice-clone consumer needs one lookup instead of three.
        const voice = await readVoiceBinding({ database, actorId: ctx.params.actorId, },);
        return jsonResponse({ ...actor, voice, },);
      },
      {
        params: ActorIdParams,
        response: {
          200: t.Any(),
          401: ErrorResponse,
          404: ErrorResponse,
        },
        detail: {
          summary: "Get actor",
          description: "Get a character or actor by ID. Respects visibility rules.",
          tags: ["Characters",],
        },
      },
    );
}

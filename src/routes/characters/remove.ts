// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { can, } from "../../users/permissions";
import {
  ActorIdParams,
  ErrorResponse,
} from "../../validation/schemas";
import { HttpStatus, jsonError, jsonNoContent, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { actors: { ":actorId": { ...; }; }; }; }, { ...; }, { ...; }>}
 */
export function removeRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return new Elysia({ name: "characters-remove", },)
    .delete(
      `${prefix}/actors/:actorId`,
      async (ctx,) => {
        const auth = requestAuth(ctx,);
        const userId = requireUserId(auth,);
        if (typeof userId !== "string") { return userId; }

        const actor = await database
          .selectFrom("actors",)
          .selectAll()
          .where("id", "=", ctx.params.actorId,)
          .executeTakeFirst();

        if (!actor) {
          return jsonError({
            message: auth.t?.("characters.actorNotFound",) ?? "Actor not found",
            status: HttpStatus.NotFound,
          },);
        }

        const isOwner = actor.owner_id === userId;
        const canDelete = isOwner
          ? (can(auth.userRole, "character.delete_own",) || can(auth.userRole, "character.delete_any",))
          : can(auth.userRole, "character.delete_any",);

        if (!canDelete) {
          return jsonError({ message: auth.t?.("errors.forbidden",) ?? "Forbidden", status: HttpStatus.Forbidden, },);
        }

        await database.deleteFrom("actors",).where("id", "=", ctx.params.actorId,).execute();
        return jsonNoContent();
      },
      {
        params: ActorIdParams,
        response: {
          204: t.Void(),
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Delete actor",
          description: "Delete a character or actor. Owner or admin only.",
          tags: ["Characters",],
        },
      },
    );
}

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { BodySystemService, } from "../../rpg/body-systems/service";
import { ErrorResponse, } from "../../validation/schemas";
import { internalError, jsonResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import {
  log,
  nsfwAccessErrorResponse,
  requireNsfwActorAccess,
  requireNsfwRouteAccess,
} from "./shared";
import type { HandlerOpts, } from "./types";

/**
 * Allowed fields on PUT /api/nsfw/body/:actorId.
 *
 * BUG-nsfw-body-profile-mass-assignment: the schema is declared on the
 * Elysia route (line 81). Elysia validates the body against this shape
 * before the handler runs, so a body containing `actorId`, `id`, or any
 * other internal field is rejected at the HTTP boundary. The downstream
 * service (`BodySystemService.updateProfile`) also picks fields by name
 * rather than spreading the input — defense in depth.
 */
const bodyUpdateSchema = t.Object({
  stamina: t.Optional(t.Number({ minimum: 1, maximum: 100, },),),
  flexibility: t.Optional(t.Number({ minimum: 1, maximum: 100, },),),
  sensitivity: t.Optional(t.Number({ minimum: 1, maximum: 100, },),),
  endurance: t.Optional(t.Number({ minimum: 1, maximum: 100, },),),
  sizeCategory: t.Optional(t.Union([
    t.Literal("petite",),
    t.Literal("small",),
    t.Literal("average",),
    t.Literal("large",),
    t.Literal("massive",),
  ],),),
  build: t.Optional(t.Union([
    t.Literal("slim",),
    t.Literal("athletic",),
    t.Literal("average",),
    t.Literal("curvy",),
    t.Literal("muscular",),
    t.Literal("heavy",),
  ],),),
  beauty: t.Optional(t.Number({ minimum: 1, maximum: 100, },),),
  charisma: t.Optional(t.Number({ minimum: 1, maximum: 100, },),),
  style: t.Optional(t.Number({ minimum: 1, maximum: 100, },),),
  scent: t.Optional(t.Union([t.String({ maxLength: 200, },), t.Null(),],),),
},);

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { nsfw: { body: { ":actorId": { ...; }; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function bodyRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;
  const bodyService = new BodySystemService(database,);

  return (
    new Elysia({ name: "nsfw-body", },)
      .get(
        `${prefix}/nsfw/body/:actorId`,
        async (ctx,) => {
          const auth = await requireNsfwActorAccess(database, ctx.params.actorId, requestAuth(ctx,),);
          if (typeof auth !== "string") { return auth; }
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            const profile = await bodyService.getProfile(ctx.params.actorId,);
            return jsonResponse(profile,);
          } catch (error) {
            return internalError(log(), "Failed to get body profile", error,);
          }
        },
        {
          response: {
            200: t.Any(),
            401: ErrorResponse,
            403: ErrorResponse,
            500: ErrorResponse,
          },
        },
      )
      .put(
        `${prefix}/nsfw/body/:actorId`,
        async (ctx,) => {
          const auth = await requireNsfwActorAccess(database, ctx.params.actorId, requestAuth(ctx,),);
          if (typeof auth !== "string") { return auth; }
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            // bodyUpdateSchema whitelists the allowed fields above. Elysia will
            // reject any unrecognised key with a 422 before this handler runs.
            const success = await bodyService.updateProfile(
              ctx.params.actorId,
              ctx.body,
            );

            return jsonResponse({ success, },);
          } catch (error) {
            return internalError(log(), "Failed to update body profile", error,);
          }
        },
        {
          body: bodyUpdateSchema,
          response: {
            200: t.Object({ success: t.Boolean(), },),
            401: ErrorResponse,
            403: ErrorResponse,
            422: ErrorResponse,
            500: ErrorResponse,
          },
        },
      )
  );
}

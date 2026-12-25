// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { MoodService, } from "../../characters/services/mood-service";
import {
  ActorIdParams,
  ErrorResponse,
  MoodEventBody,
} from "../../validation/schemas";
import { checkActorOwnership, } from "../actor-auth";
import {
  HttpStatus,
  jsonCreated,
  jsonError,
  jsonResponse,
  parsePaginationParams,
  requireUserId,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { HandlerOpts, } from "./types";

/**
 * Mood events sub-plugin — log and list actor mood events.
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { actors: { ":actorId": { ...; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function eventsRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;
  const moodService = MoodService(database,);

  return (
    new Elysia({ name: "character-mood-events", },)
      .post(`${prefix}/actors/:actorId/mood/events`, async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (userId instanceof Response) { return userId; }

        const { actorId, } = ctx.params;
        const {
          worldId,
          eventType,
          happinessDelta,
          moodOverride,
          source,
          sourceId,
        } = ctx.body;

        if (!(await checkActorOwnership(database, actorId, userId, requestAuth(ctx,).userRole,))) {
          return jsonError({
            message: requestAuth(ctx,).t?.("characters.actorNotFound",) ?? "Actor not found",
            status: HttpStatus.NotFound,
          },);
        }

        if (typeof happinessDelta !== "number" || typeof source !== "string") {
          return jsonError({
            message: requestAuth(ctx,).t?.("validation.requiredFields",) ??
              "Missing required fields: happinessDelta (number), source (string)",
            status: HttpStatus.UnprocessableEntity,
          },);
        }

        const eventId = await moodService.logEvent({
          actorId,
          worldId,
          eventType,
          happinessDelta,
          moodOverride,
          source,
          sourceId,
        },);

        return jsonCreated({ id: eventId, },);
      }, {
        params: ActorIdParams,
        body: MoodEventBody,
        response: {
          201: t.Object({ id: t.String(), },),
          401: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Log mood event",
          description: "Log a mood event with happiness delta and optional mood override.",
          tags: ["Character Mood",],
        },
      },)
      .get(`${prefix}/actors/:actorId/mood/events`, async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (userId instanceof Response) { return userId; }

        const { actorId, } = ctx.params;
        const worldId = ctx.query.worldId;

        const pagination = parsePaginationParams(
          { size: ctx.query.limit, },
          { defaultPageSize: 50, },
        );

        if (pagination instanceof Response) { return pagination; }
        const { pageSize: limit, } = pagination;

        if (!(await checkActorOwnership(database, actorId, userId, requestAuth(ctx,).userRole,))) {
          return jsonError({
            message: requestAuth(ctx,).t?.("characters.actorNotFound",) ?? "Actor not found",
            status: HttpStatus.NotFound,
          },);
        }

        const events = await moodService.getEvents(actorId, worldId, limit,);
        return jsonResponse(events,);
      }, {
        params: ActorIdParams,
        response: {
          200: t.Array(t.Object({
            id: t.String(),
            actor_id: t.String(),
            world_id: t.Nullable(t.String(),),
            event_type: t.String(),
            happiness_delta: t.Number(),
            mood_override: t.Nullable(t.String(),),
            source: t.String(),
            source_id: t.Nullable(t.String(),),
            created_at: t.String(),
          },),),
          400: ErrorResponse,
          401: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "List mood events",
          description: "List mood events for an actor, optionally filtered by world.",
          tags: ["Character Mood",],
        },
      },)
  );
}

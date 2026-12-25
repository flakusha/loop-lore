// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { FantasyService, } from "../../rpg/fantasies/service";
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
 * Authorize an NSFW fantasy write request (auth, actor ownership, route consent).
 * @param ctx - Elysia handler context
 * @param body - parsed request body
 * @param database - database handle
 * @param config - server config
 * @returns parsed request body + actor id on success, else the error response
 */
async function authorizeFantasyWrite(
  ctx: unknown,
  body: Record<string, unknown>,
  database: HandlerOpts["database"],
  config: HandlerOpts["config"],
): Promise<Response | { body: Record<string, unknown>; actorId: string }> {
  const userId = requireUserId(ctx,);
  if (typeof userId !== "string") { return userId; }
  const actorId = (body.actorId as string) ?? "";
  const chatId = (body.chatId as string) ?? null;

  const ownership = await requireNsfwActorAccess(database, actorId, requestAuth(ctx,),);
  if (typeof ownership !== "string") { return ownership; }

  const consent = await requireNsfwRouteAccess(database, config, userId, {
    chatId,
    actorId,
  },);

  if (!consent.ok) { return nsfwAccessErrorResponse(consent.reason,); }

  return { body, actorId, };
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { nsfw: { fantasies: { ...; }; }; }; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function fantasyRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;
  const fantasyService = new FantasyService(database,);

  return (
    new Elysia({ name: "nsfw-fantasies", },)
      .get(
        `${prefix}/nsfw/fantasies/:actorId`,
        async (ctx,) => {
          const auth = await requireNsfwActorAccess(database, ctx.params.actorId, requestAuth(ctx,),);
          if (typeof auth !== "string") { return auth; }
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            const fantasies = await fantasyService.getActorFantasies(ctx.params.actorId,);
            return jsonResponse(fantasies,);
          } catch (error) {
            return internalError(log(), "Failed to get fantasies", error,);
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
      .post(
        `${prefix}/nsfw/fantasies`,
        async (ctx,) => {
          try {
            const body = ctx.body as Record<string, unknown>;
            const authorized = await authorizeFantasyWrite(ctx, body, database, config,);
            if (authorized instanceof Response) { return authorized; }
            const { actorId, } = authorized;

            const fantasy = await fantasyService.createFantasy({
              database,
              actorId,
              name: body.name as string,
              category: body.category as any,
              intensity: body.intensity as any,
              discoveredThrough: body.discoveredThrough as string | undefined,
            },);

            return jsonResponse(fantasy,);
          } catch (error) {
            return internalError(log(), "Failed to create fantasy", error,);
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
      .post(
        `${prefix}/nsfw/fantasies/discover`,
        async (ctx,) => {
          try {
            const body = ctx.body as Record<string, unknown>;
            const authorized = await authorizeFantasyWrite(ctx, body, database, config,);
            if (authorized instanceof Response) { return authorized; }
            const { actorId, } = authorized;

            const result = await fantasyService.attemptDiscovery(
              actorId,
              body.context as string,
              (body.discoveryChance as number) ?? 0.1,
            );

            return jsonResponse(result,);
          } catch (error) {
            return internalError(log(), "Failed to discover fantasy", error,);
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
      .post(
        `${prefix}/nsfw/fantasies/:id/explore`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            // Load-then-own: the fantasy id names the row; only the owner of
            // its actor may record exploration against it. A missing fantasy
            // keeps the legacy path (recordExploration reports false).
            const fantasy = await database
              .selectFrom("character_fantasies",)
              .select("actor_id",)
              .where("id", "=", ctx.params.id,)
              .executeTakeFirst();

            if (fantasy) {
              const ownership = await requireNsfwActorAccess(database, fantasy.actor_id, requestAuth(ctx,),);
              if (typeof ownership !== "string") { return ownership; }
            }

            const body = ctx.body as Record<string, unknown>;
            const success = await fantasyService.recordExploration(
              ctx.params.id,
              body.feeling as string | undefined,
            );

            return jsonResponse({ success, },);
          } catch (error) {
            return internalError(log(), "Failed to record exploration", error,);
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
  );
}

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { SeductionService, } from "../../rpg/seduction/service";
import type { ReputationTier, } from "../../schemas";
import { ErrorResponse, NsfwSeductionAttemptBody, } from "../../validation/schemas";
import { internalError, jsonError, jsonResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import {
  checkNsfwTargetAccess,
  log,
  nsfwAccessErrorResponse,
  requireNsfwActorAccess,
  requireNsfwRouteAccess,
} from "./shared";
import type { HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { nsfw: { desire: { ...; }; }; }; } & ... 4 more ... & { ...; }, { ...; }, { ...; }>}
 */
export function seductionRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;
  const seductionService = new SeductionService(database,);

  return (
    new Elysia({ name: "nsfw-seduction", },)
      .get(
        `${prefix}/nsfw/desire/:actorId`,
        async (ctx,) => {
          const auth = await requireNsfwActorAccess(database, ctx.params.actorId, requestAuth(ctx,),);
          if (typeof auth !== "string") { return auth; }
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            const profile = await seductionService.getDesireProfile(ctx.params.actorId,);
            return jsonResponse(profile,);
          } catch (error) {
            return internalError(log(), "Failed to get desire profile", error,);
          }
        },
        { response: { 200: t.Any(), 401: ErrorResponse, 403: ErrorResponse, 500: ErrorResponse, }, },
      )
      .put(
        `${prefix}/nsfw/desire/:actorId`,
        async (ctx,) => {
          const auth = await requireNsfwActorAccess(database, ctx.params.actorId, requestAuth(ctx,),);
          if (typeof auth !== "string") { return auth; }
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            const body = ctx.body as Record<string, unknown>;
            const success = await seductionService.updateDesireProfile(
              ctx.params.actorId,
              body,
            );

            return jsonResponse({ success, },);
          } catch (error) {
            return internalError(log(), "Failed to update desire profile", error,);
          }
        },
        { response: { 200: t.Any(), 401: ErrorResponse, 403: ErrorResponse, 500: ErrorResponse, }, },
      )
      .get(
        `${prefix}/nsfw/skills/:actorId`,
        async (ctx,) => {
          const auth = await requireNsfwActorAccess(database, ctx.params.actorId, requestAuth(ctx,),);
          if (typeof auth !== "string") { return auth; }
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            const skills = await seductionService.getActorSkills(ctx.params.actorId,);
            return jsonResponse(skills,);
          } catch (error) {
            return internalError(log(), "Failed to get seduction skills", error,);
          }
        },
        { response: { 200: t.Any(), 401: ErrorResponse, 403: ErrorResponse, 500: ErrorResponse, }, },
      )
      .post(
        `${prefix}/nsfw/seduction/attempt`,
        async (ctx,) => {
          try {
            const userId = requireUserId(ctx,);
            if (typeof userId !== "string") { return userId; }
            const body = ctx.body;
            const chatId = (body.chatId as string) ?? null;
            const actorId = (body.actorId as string) ?? "";
            const targetId = (body.targetId as string) ?? "";

            const ownership = await requireNsfwActorAccess(database, actorId, requestAuth(ctx,),);
            if (typeof ownership !== "string") { return ownership; }

            if (
              targetId &&
              !(await checkNsfwTargetAccess(database, targetId, userId, requestAuth(ctx,).userRole, chatId,))
            ) {
              return jsonError("Forbidden", 403,);
            }

            const consent = await requireNsfwRouteAccess(database, config, userId, {
              chatId,
              actorId,
            },);

            if (!consent.ok) { return nsfwAccessErrorResponse(consent.reason,); }

            const result = await seductionService.attemptSeduction({
              database,
              actorId,
              targetId,
              skillCategory: body.skillCategory as any,
              approach: body.approach as string,
              worldId: (body.worldId as string) ?? null,
              reputationTier: (body.reputationTier as ReputationTier) ?? undefined,
            },);

            return jsonResponse(result,);
          } catch (error) {
            return internalError(log(), "Failed to attempt seduction", error,);
          }
        },
        { body: NsfwSeductionAttemptBody, response: { 200: t.Any(), 422: ErrorResponse, }, },
      )
      .get(
        `${prefix}/nsfw/arousal/:actorId`,
        async (ctx,) => {
          const auth = await requireNsfwActorAccess(database, ctx.params.actorId, requestAuth(ctx,),);
          if (typeof auth !== "string") { return auth; }
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            const worldId = (ctx.query.worldId as string) ?? null;
            const arousal = await seductionService.getArousal(ctx.params.actorId, worldId,);
            return jsonResponse(arousal,);
          } catch (error) {
            return internalError(log(), "Failed to get arousal state", error,);
          }
        },
        { response: { 200: t.Any(), 401: ErrorResponse, 403: ErrorResponse, 500: ErrorResponse, }, },
      )
      .post(
        `${prefix}/nsfw/arousal/:actorId`,
        async (ctx,) => {
          const auth = await requireNsfwActorAccess(database, ctx.params.actorId, requestAuth(ctx,),);
          if (typeof auth !== "string") { return auth; }
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            const body = ctx.body as Record<string, unknown>;
            const newLevel = await seductionService.modifyArousal(
              ctx.params.actorId,
              body.delta as number,
              (body.worldId as string) ?? null,
              body.source as string | undefined,
            );

            return jsonResponse({ level: newLevel, },);
          } catch (error) {
            return internalError(log(), "Failed to modify arousal", error,);
          }
        },
        { response: { 200: t.Any(), 401: ErrorResponse, 403: ErrorResponse, 500: ErrorResponse, }, },
      )
  );
}

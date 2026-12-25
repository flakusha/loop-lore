// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { EncounterService, } from "../../rpg/encounters/service";
import { LocationNsfwService, } from "../../rpg/location-nsfw/service";
import { ErrorResponse, NsfwEncounterCreateBody, } from "../../validation/schemas";
import { internalError, jsonError, jsonResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { requireWorldAccess, } from "../worlds/access";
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
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { nsfw: { encounters: { ...; }; }; }; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function encounterRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;
  const encounterService = new EncounterService(database,);
  const locationNsfwService = new LocationNsfwService(database,);

  // Party membership = the caller owns at least one participant actor.
  // Contract: read/advance party checks are OWNERSHIP-ONLY (chatId is null), so
  // a chat-membership-only party (accepted at create time via `chatId`) cannot
  // read or advance the encounter — the encounter row stores no chat id, so
  // there is nothing to check chat membership against. Widening that needs a
  // persisted chat reference on the encounter row and is out of scope here.
  async function ownsAnyParticipant(
    participants: string[],
    userId: string,
    userRole: string | null,
  ): Promise<boolean> {
    for (const participant of participants) {
      if (await checkNsfwTargetAccess(database, participant, userId, userRole, null,)) { return true; }
    }

    return false;
  }

  return (
    new Elysia({ name: "nsfw-encounters", },)
      .post(
        `${prefix}/nsfw/encounters`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          try {
            const body = ctx.body;
            const actorId = (body.actorId as string) ?? "";
            const chatId = (body.chatId as string) ?? null;
            const locationId = (body.locationId as string) ?? null;

            const ownership = await requireNsfwActorAccess(database, actorId, requestAuth(ctx,),);
            if (typeof ownership !== "string") { return ownership; }

            const participants = Array.isArray(body.participants,) ? (body.participants as string[]) : [];
            for (const p of participants) {
              if (!(await checkNsfwTargetAccess(database, p, userId, requestAuth(ctx,).userRole, chatId,))) {
                return jsonError("Forbidden", 403,);
              }
            }

            const access = await requireNsfwRouteAccess(database, config, userId, {
              chatId,
              actorId,
            },);

            if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }

            // N3: location must be suitable for NSFW encounters (privacy).
            if (locationId) {
              const suitable = await locationNsfwService.isSuitableForEncounter(locationId,);
              if (!suitable.suitable) {
                return jsonError(`Location not suitable for NSFW encounter: ${suitable.reason ?? "unknown"}`, 400,);
              }
            }

            const encounter = await encounterService.createEncounter({
              database,
              worldId: (body.worldId as string) ?? null,
              locationId,
              encounterType: body.encounterType as any,
              intensity: body.intensity as any,
              narrativeStyle: body.narrativeStyle as any,
              participants: body.participants as string[],
              contentTags: body.contentTags as string[] | undefined,
            },);

            return jsonResponse(encounter,);
          } catch (error) {
            return internalError(log(), "Failed to create encounter", error,);
          }
        },
        { body: NsfwEncounterCreateBody, response: { 200: t.Any(), 422: ErrorResponse, }, },
      )
      .get(
        `${prefix}/nsfw/encounters/:id`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            const encounter = await encounterService.getEncounter(ctx.params.id,);
            // Missing and not-a-party are indistinguishable: an existence
            // oracle would let a caller probe encounter ids (404 vs 403).
            if (!encounter) {
              return jsonError("Encounter not found", 404,);
            }

            if (!(await ownsAnyParticipant(encounter.participants, userId, requestAuth(ctx,).userRole,))) {
              return jsonError("Encounter not found", 404,);
            }

            return jsonResponse(encounter,);
          } catch (error) {
            return internalError(log(), "Failed to get encounter", error,);
          }
        },
        {
          response: { 200: t.Any(), 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, 500: ErrorResponse, },
        },
      )
      .post(
        `${prefix}/nsfw/encounters/:id/advance`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            const existing = await encounterService.getEncounter(ctx.params.id,);
            // Missing and not-a-party are indistinguishable (no existence
            // oracle), and a missing encounter must NOT reach advancePhase —
            // it would synthesise a completed result for a row that is not there.
            if (!existing) {
              return jsonError("Encounter not found", 404,);
            }

            if (!(await ownsAnyParticipant(existing.participants, userId, requestAuth(ctx,).userRole,))) {
              return jsonError("Encounter not found", 404,);
            }

            const result = await encounterService.advancePhase(ctx.params.id,);
            return jsonResponse(result,);
          } catch (error) {
            return internalError(log(), "Failed to advance encounter", error,);
          }
        },
        {
          response: { 200: t.Any(), 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, 500: ErrorResponse, },
        },
      )
      .get(
        `${prefix}/nsfw/encounters/world/:worldId`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            // Read scope mirrors the sibling NSFW read routes: the world
            // decides who may list its encounters at all.
            const worldErr = await requireWorldAccess(
              database,
              ctx.params.worldId,
              userId,
              requestAuth(ctx,).userRole,
            );

            if (worldErr) { return worldErr; }
            const encounters = await encounterService.listEncounters(ctx.params.worldId,);
            // World list is party-scoped: only encounters the caller is a
            // party to (owns a participant) are visible.
            const visible = [];
            for (const encounter of encounters) {
              if (await ownsAnyParticipant(encounter.participants, userId, requestAuth(ctx,).userRole,)) {
                visible.push(encounter,);
              }
            }

            return jsonResponse(visible,);
          } catch (error) {
            return internalError(log(), "Failed to list encounters", error,);
          }
        },
        {
          response: { 200: t.Any(), 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, 500: ErrorResponse, },
        },
      )
  );
}

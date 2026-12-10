// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, } from "elysia";
import { EncounterService, } from "../../rpg/encounters/service";
import { LocationNsfwService, } from "../../rpg/location-nsfw/service";
import { NsfwEncounterCreateBody, } from "../../validation/schemas";
import { internalError, jsonError, jsonResponse, requireUserId, } from "../http-utils";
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

  // Party membership = owning at least one participant actor. The create
  // route requires ownership of the main actor and owned-or-chat-participant
  // checks for every participant; read/advance require the same ownership
  // relation, scoped to party membership.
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
        async (ctx: any,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          try {
            const body = ctx.body;
            const actorId = (body.actorId as string) ?? "";
            const chatId = (body.chatId as string) ?? null;
            const locationId = (body.locationId as string) ?? null;

            const ownership = await requireNsfwActorAccess(database, actorId, ctx,);
            if (typeof ownership !== "string") { return ownership; }

            const participants = Array.isArray(body.participants,) ? (body.participants as string[]) : [];
            for (const p of participants) {
              if (!(await checkNsfwTargetAccess(database, p, userId, ctx.userRole ?? null, chatId,))) {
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
        { body: NsfwEncounterCreateBody, },
      )
      .get(
        `${prefix}/nsfw/encounters/:id`,
        async (ctx: any,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            const encounter = await encounterService.getEncounter(ctx.params.id,);
            if (!encounter) {
              return jsonError("Encounter not found", 404,);
            }

            if (!(await ownsAnyParticipant(encounter.participants, userId, ctx.userRole ?? null,))) {
              return jsonError("Forbidden", 403,);
            }

            return jsonResponse(encounter,);
          } catch (error) {
            return internalError(log(), "Failed to get encounter", error,);
          }
        },
      )
      .post(
        `${prefix}/nsfw/encounters/:id/advance`,
        async (ctx: any,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            const existing = await encounterService.getEncounter(ctx.params.id,);
            if (existing && !(await ownsAnyParticipant(existing.participants, userId, ctx.userRole ?? null,))) {
              return jsonError("Forbidden", 403,);
            }

            const result = await encounterService.advancePhase(ctx.params.id,);
            return jsonResponse(result,);
          } catch (error) {
            return internalError(log(), "Failed to advance encounter", error,);
          }
        },
      )
      .get(
        `${prefix}/nsfw/encounters/world/:worldId`,
        async (ctx: any,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            const encounters = await encounterService.listEncounters(ctx.params.worldId,);
            // World list is party-scoped: only encounters the caller is a
            // party to (owns a participant) are visible.
            const visible = [];
            for (const encounter of encounters) {
              if (await ownsAnyParticipant(encounter.participants, userId, ctx.userRole ?? null,)) {
                visible.push(encounter,);
              }
            }

            return jsonResponse(visible,);
          } catch (error) {
            return internalError(log(), "Failed to list encounters", error,);
          }
        },
      )
  );
}

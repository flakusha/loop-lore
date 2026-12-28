// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Location-scoped trait routes (Layer 3).
 */
import { Elysia, t, } from "elysia";
import { TraitsService, } from "../../characters/services/traits-service";
import {
  ErrorResponse,
  LocationTraitCreateBody,
  TraitResponse,
} from "../../validation/schemas";
import { type HandlerOpts, requireActorAccess, } from "../actor-auth";
import { HttpStatus, jsonCreated, jsonError, jsonNoContent, jsonResponse, } from "../http-utils";

const ActorIdLocationParams = t.Object({
  actorId: t.String({ format: "uuid", },),
  locationId: t.String({ format: "uuid", },),
},);

const ActorIdLocationTraitParams = t.Object({
  actorId: t.String({ format: "uuid", },),
  locationId: t.String({ format: "uuid", },),
  traitName: t.String(),
},);

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { actors: { ":actorId": { ...; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function locationTraitRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;
  const traitsService = TraitsService(database,);
  const locationExists = async (locationId: string,): Promise<boolean> => {
    const location = await database
      .selectFrom("locations",)
      .select("id",)
      .where("id", "=", locationId,)
      .executeTakeFirst();

    return Boolean(location,);
  };

  return new Elysia({ name: "character-traits-location", },)
    .get(`${prefix}/actors/:actorId/traits/location/:locationId`, async (ctx,) => {
      const userId = await requireActorAccess(ctx, database,);
      if (userId instanceof Response) { return userId; }

      const { actorId, locationId, } = ctx.params as { actorId: string; locationId: string };
      if (!(await locationExists(locationId,))) {
        return jsonError({ message: "Location not found", status: HttpStatus.NotFound, },);
      }

      // character_location_traits has no trait_category column; the POST handler
      // defaults category to "custom", so GET reports the same default.
      const traits = await traitsService.getLocationTraits(actorId, locationId,);
      return jsonResponse(traits.map((row,) => ({
        ...row,
        trait_category: "custom",
        value: row.trait_value,
      })),);
    }, {
      params: ActorIdLocationParams,
      response: { 200: t.Array(TraitResponse,), 401: ErrorResponse, 404: ErrorResponse, },
      detail: {
        summary: "List location traits",
        description: "List all location-scoped traits for an actor.",
        tags: ["Character Traits",],
      },
    },)
    .post(`${prefix}/actors/:actorId/traits/location/:locationId`, async (ctx,) => {
      const userId = await requireActorAccess(ctx, database,);
      if (userId instanceof Response) { return userId; }

      const { actorId, locationId, } = ctx.params as { actorId: string; locationId: string };
      if (!(await locationExists(locationId,))) {
        return jsonError({ message: "Location not found", status: HttpStatus.NotFound, },);
      }

      const { trait_category, trait_name, value, bonus, penalty, effects, } = (ctx.body ?? {}) as Record<
        string,
        unknown
      >;

      const id = await traitsService.createLocationTrait({
        actorId,
        locationId,
        category: (trait_category as string | undefined) ?? "custom",
        name: trait_name as string,
        value: (value as string | undefined) ?? "",
        bonus: bonus as number | undefined,
        penalty: penalty as number | undefined,
        effects: effects as string | undefined,
      },);

      return jsonCreated({ id, },);
    }, {
      params: ActorIdLocationParams,
      body: LocationTraitCreateBody,
      response: { 201: t.Object({ id: t.String(), },), 400: ErrorResponse, 401: ErrorResponse, 404: ErrorResponse, },
      detail: {
        summary: "Create location trait",
        description: "Create a location-scoped trait for an actor.",
        tags: ["Character Traits",],
      },
    },)
    .delete(`${prefix}/actors/:actorId/traits/location/:locationId/:traitName`, async (ctx,) => {
      const userId = await requireActorAccess(ctx, database,);
      if (userId instanceof Response) { return userId; }

      const { actorId, locationId, traitName, } = ctx.params as {
        actorId: string;
        locationId: string;
        traitName: string;
      };

      if (!(await locationExists(locationId,))) {
        return jsonError({ message: "Location not found", status: HttpStatus.NotFound, },);
      }

      await traitsService.deleteLocationTrait(actorId, locationId, traitName,);
      return jsonNoContent();
    }, {
      params: ActorIdLocationTraitParams,
      response: { 204: t.Void(), 401: ErrorResponse, 404: ErrorResponse, },
      detail: {
        summary: "Delete location trait",
        description: "Delete a location-scoped trait from an actor.",
        tags: ["Character Traits",],
      },
    },);
}

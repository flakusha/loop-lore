// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Location-anomaly endpoints (059).
 *
 *   GET    /api/worlds/:worldId/anomalies?locationId=...
 *   POST   /api/worlds/:worldId/anomalies
 *   POST   /api/worlds/:worldId/anomalies/:anomalyId/discover
 *   POST   /api/worlds/:worldId/anomalies/sweep
 *
 * Read access is `requireWorldAccess`; placement and the sweep are
 * `requireWorldOwner`, because an owner-authored anomaly changes what
 * every member experiences at a location. Discovery is a read-shaped
 * action an ordinary member performs on their own character, so it takes
 * the same gate as the list.
 */
import { Elysia, t, } from "elysia";
import { AnomalyTypeSchema, } from "../../validation/db-schemas";
import { ErrorResponse, } from "../../validation/schemas";
import { discoverAnomaly, expireAnomalies, listAnomalies, placeAnomaly, } from "../../worlds/anomalies";
import { extractAuth, HttpStatus, jsonCreated, jsonError, jsonResponse, routeSpec, } from "../http-utils";
import { requireWorldAccess, requireWorldOwner, } from "./access";
import { WorldRouteError, worldRouteErrorResponse, } from "./route-errors";
import type { HandleOpts, } from "./types";

/** Body of the placement POST. */
const PlaceBody = t.Object({
  locationId: t.String(),
  name: t.String({ minLength: 1, },),
  type: t.Optional(AnomalyTypeSchema,),
  statModifiers: t.Optional(t.Record(t.String(), t.Number(),),),
  damageOverTime: t.Optional(t.Number(),),
  healingOverTime: t.Optional(t.Number(),),
  experienceMultiplier: t.Optional(t.Number(),),
  lootMultiplier: t.Optional(t.Number(),),
  specialEffects: t.Optional(t.Array(t.String(),),),
  durationSeconds: t.Optional(t.Number(),),
  discoveryChance: t.Optional(t.Number({ minimum: 0, maximum: 1, },),),
  interactionRequired: t.Optional(t.UnionEnum(["optional", "required",],),),
},);

/** Body of the discovery POST. */
const DiscoverBody = t.Object({ seed: t.Number(), },);

/**
 * Location-anomaly routes (059).
 * @param opts shared route options (database, config)
 * @param prefix route prefix, `/api` by default
 * @returns the Elysia plugin exposing the anomaly endpoints
 */
export function anomalyRoutes(opts: HandleOpts, prefix = "/api",) {
  const { database, } = opts;

  return new Elysia({ name: "worlds-anomalies", },)
    .get(
      `${prefix}/worlds/:worldId/anomalies`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }
        if (!ctx.query.locationId) {
          return jsonError({ message: "locationId is required", status: HttpStatus.BadRequest, },);
        }

        return jsonResponse({
          data: await listAnomalies({
            db: database,
            worldId: ctx.params.worldId,
            locationId: ctx.query.locationId,
          },),
        },);
      },
      {
        query: t.Object({ locationId: t.String(), },),
        ...routeSpec({
          response: {
            200: t.Object({ data: t.Array(t.Any(),), },),
            400: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
            500: ErrorResponse,
          },
          summary: "List location anomalies",
          description: "Every anomaly currently attached to one location, newest last.",
          tags: ["Worlds",],
        },),
      },
    )
    .post(
      `${prefix}/worlds/:worldId/anomalies`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldOwner(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }

        try {
          if (ctx.body.name.trim().length === 0) {
            throw new WorldRouteError("invalid", "Anomaly name must not be blank",);
          }

          const location = await database
            .selectFrom("locations",)
            .select("world_id",)
            .where("id", "=", ctx.body.locationId,)
            .executeTakeFirst();

          if (!location) { throw new WorldRouteError("not_found", "Location not found",); }
          if (location.world_id !== ctx.params.worldId) {
            throw new WorldRouteError("invalid", "Location does not belong to this world",);
          }

          const anomaly = await placeAnomaly({
            db: database,
            worldId: ctx.params.worldId,
            locationId: ctx.body.locationId,
            now: new Date(),
            input: {
              name: ctx.body.name,
              type: ctx.body.type ?? "neutral",
              statModifiers: ctx.body.statModifiers,
              damageOverTime: ctx.body.damageOverTime,
              healingOverTime: ctx.body.healingOverTime,
              experienceMultiplier: ctx.body.experienceMultiplier,
              lootMultiplier: ctx.body.lootMultiplier,
              specialEffects: ctx.body.specialEffects,
              durationSeconds: ctx.body.durationSeconds,
              discoveryChance: ctx.body.discoveryChance,
              interactionRequired: ctx.body.interactionRequired,
            },
          },);

          return jsonCreated({ data: anomaly, },);
        } catch (error) {
          return worldRouteErrorResponse(error, "Failed to place anomaly",);
        }
      },
      {
        body: PlaceBody,
        ...routeSpec({
          response: {
            201: t.Object({ data: t.Any(), },),
            400: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
            500: ErrorResponse,
          },
          summary: "Place an anomaly",
          description: "Attach a new anomaly to a location. Starts undiscovered.",
          tags: ["Worlds",],
        },),
      },
    )
    .post(
      `${prefix}/worlds/:worldId/anomalies/sweep`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldOwner(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }

        return jsonResponse({
          removed: await expireAnomalies({ db: database, now: new Date(), worldId: ctx.params.worldId, },),
        },);
      },
      {
        ...routeSpec({
          response: {
            200: t.Object({ removed: t.Number(), },),
            403: ErrorResponse,
            404: ErrorResponse,
            500: ErrorResponse,
          },
          summary: "Sweep expired anomalies",
          description: "Delete this world's anomalies whose lifetime has run out. Permanent ones are untouched.",
          tags: ["Worlds",],
        },),
      },
    )
    .post(
      `${prefix}/worlds/:worldId/anomalies/:anomalyId/discover`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }

        try {
          const anomaly = await database
            .selectFrom("location_anomalies",)
            .select("id",)
            .where("id", "=", ctx.params.anomalyId,)
            .where("world_id", "=", ctx.params.worldId,)
            .executeTakeFirst();

          if (!anomaly) { throw new WorldRouteError("not_found", "Anomaly not found",); }

          const result = await discoverAnomaly({
            db: database,
            worldId: ctx.params.worldId,
            anomalyId: ctx.params.anomalyId,
            seed: ctx.body.seed,
            now: new Date(),
          },);

          return jsonResponse({ data: result, },);
        } catch (error) {
          return worldRouteErrorResponse(error, "Failed to roll anomaly discovery",);
        }
      },
      {
        body: DiscoverBody,
        ...routeSpec({
          response: {
            200: t.Object({ data: t.Any(), },),
            400: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
            500: ErrorResponse,
          },
          summary: "Roll for anomaly discovery",
          description:
            "Seeded roll against the anomaly's discovery chance. The same seed always resolves the same way.",
          tags: ["Worlds",],
        },),
      },
    );
}

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * World conditions endpoints. Reads follow the world access rule; the
 * advance POST is owner/admin only because it moves the world clock.
 *
 *   GET  /api/worlds/:worldId/conditions
 *   GET  /api/worlds/:worldId/conditions/history
 *   POST /api/worlds/:worldId/conditions/advance
 */
import { Elysia, t, } from "elysia";
import { ErrorResponse, } from "../../validation/schemas";
import {
  advanceConditions,
  ConditionsError,
  getConditions,
  listConditionHistory,
  SEASON,
  TIME_OF_DAY,
  WEATHER,
  WorldConditionMode,
} from "../../worlds/conditions";
import type { Season, TimeOfDay, Weather, } from "../../worlds/conditions";
import {
  extractAuth,
  HttpStatus,
  jsonCreated,
  jsonError,
  jsonResponse,
  routeDetail,
  routeErrors,
} from "../http-utils";
import { requireWorldAccess, requireWorldOwner, } from "./access";
import type { HandleOpts, } from "./types";

/** `t.UnionEnum` needs a non-empty TUPLE; `Object.values` widens to a plain array. */
const WEATHER_VALUES = Object.values(WEATHER,) as [Weather, ...Weather[],];
const TIME_OF_DAY_VALUES = Object.values(TIME_OF_DAY,) as [TimeOfDay, ...TimeOfDay[],];
const SEASON_VALUES = Object.values(SEASON,) as [Season, ...Season[],];
const MODE_VALUES = Object.values(WorldConditionMode,) as [WorldConditionMode, ...WorldConditionMode[],];

/** Conditions as sent over the wire. */
const ConditionsSchema = t.Object({
  worldId: t.String(),
  weather: t.UnionEnum(WEATHER_VALUES,),
  timeOfDay: t.UnionEnum(TIME_OF_DAY_VALUES,),
  season: t.UnionEnum(SEASON_VALUES,),
  temperature: t.Number(),
  day: t.Integer(),
  worldMinute: t.Number(),
  mode: t.UnionEnum(MODE_VALUES,),
  tickIntervalMinutes: t.Integer(),
  weatherSeed: t.Integer(),
  updatedAt: t.String(),
},);

/** One ledger row as sent over the wire. */
const HistoryEntrySchema = t.Object({
  worldMinute: t.Integer(),
  weather: t.UnionEnum(WEATHER_VALUES,),
  timeOfDay: t.UnionEnum(TIME_OF_DAY_VALUES,),
  season: t.UnionEnum(SEASON_VALUES,),
  recordedAt: t.String(),
},);

/** Largest page the history endpoint will return. */
const MAX_HISTORY_LIMIT = 200;

/**
 * Map an engine error onto its HTTP response.
 * @param error the thrown engine error
 * @returns 404 for an unknown world, 400 for bad input
 * @throws {unknown} rethrows anything that is not a `ConditionsError`
 */
function conditionsErrorResponse(error: unknown,): Response {
  if (!(error instanceof ConditionsError)) { throw error; }
  const status = error.message.includes("does not exist",) ? HttpStatus.NotFound : HttpStatus.BadRequest;
  return jsonError({ message: error.message, status, },);
}

/**
 * @param opts shared route options
 * @param prefix route prefix
 * @returns the Elysia plugin carrying the three conditions endpoints
 */
export function worldConditionsRoutes(opts: HandleOpts, prefix = "/api",) {
  const { database, } = opts;

  return new Elysia({ name: "worlds-conditions", },)
    .get(
      `${prefix}/worlds/:worldId/conditions`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }
        try {
          return jsonResponse({ data: await getConditions({ db: database, worldId: ctx.params.worldId, },), },);
        } catch (e) {
          return conditionsErrorResponse(e,);
        }
      },
      {
        response: { 200: t.Object({ data: ConditionsSchema, },), ...routeErrors(), },
        ...routeDetail({
          summary: "Get world conditions",
          description: "Current weather, time of day, season and temperature for a world.",
          tags: ["Worlds",],
        },),
      },
    )
    .get(
      `${prefix}/worlds/:worldId/conditions/history`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }
        try {
          const entries = await listConditionHistory({
            db: database,
            worldId: ctx.params.worldId,
            limit: ctx.query.limit ?? 50,
          },);

          return jsonResponse({ data: entries, },);
        } catch (e) {
          return conditionsErrorResponse(e,);
        }
      },
      {
        query: t.Object({ limit: t.Optional(t.Number({ minimum: 1, maximum: MAX_HISTORY_LIMIT, },),), },),
        response: {
          200: t.Object({ data: t.Array(HistoryEntrySchema,), },),
          ...routeErrors(),
          422: ErrorResponse,
        },
        ...routeDetail({
          summary: "List world condition history",
          description: "Newest-first ledger of condition changes, keyed by world minute.",
          tags: ["Worlds",],
        },),
      },
    )
    .post(
      `${prefix}/worlds/:worldId/conditions/advance`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldOwner(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }
        try {
          const conditions = await advanceConditions({
            db: database,
            worldId: ctx.params.worldId,
            worldMinutes: ctx.body.worldMinutes,
            now: new Date(),
          },);

          return jsonCreated({ data: conditions, },);
        } catch (e) {
          return conditionsErrorResponse(e,);
        }
      },
      {
        body: t.Object({
          worldMinutes: t.Number({ minimum: 0, description: "World-clock minute to derive conditions at.", },),
        },),
        response: {
          201: t.Object({ data: ConditionsSchema, },),
          400: ErrorResponse,
          ...routeErrors(),
          403: ErrorResponse,
          422: ErrorResponse,
        },
        ...routeDetail({
          summary: "Advance world conditions",
          description: "Roll time of day, day counter, season and seeded weather to a world minute.",
          tags: ["Worlds",],
        },),
      },
    );
}

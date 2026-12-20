// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NPC Navigation Routes.
 *
 * NPC autonomous movement, pathfinding, and location-based behavior backed by
 * `NpcNavigationService` (src/rpg/npc-navigation):
 *   GET  /api/rpg/npc-navigation/actors/:actorId/state?worldId=
 *   PUT  /api/rpg/npc-navigation/actors/:actorId/state
 *   POST /api/rpg/npc-navigation/actors/:actorId/pattern
 *   POST /api/rpg/npc-navigation/actors/:actorId/move
 *   POST /api/rpg/npc-navigation/worlds/:worldId/tick
 *
 * Actor-scoped routes are gated via `requireNsfwActorAccess`; the state
 * update and move routes additionally gate the body's world via
 * `requireWorldAccess`, and world-mutation routes via `requireWorldOwner`.
 */
import { Elysia, t, } from "elysia";
import { LocationEdgeError, } from "../../locations/edge-core";
import { assertReachableHop, } from "../../locations/hop-validation";
import { type MovementPattern, NpcNavigationService, } from "../../rpg/npc-navigation";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { HttpStatus, internalError, jsonError, jsonResponse, notFoundResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { requireNsfwActorAccess, } from "../nsfw/shared";
import { requireWorldAccess, requireWorldOwner, } from "../worlds/access";
import { log, } from "./log";
import {
  findInvalidPatternTarget,
  moveBody,
  patternBody,
  stateQuery,
  updateStateBody,
} from "./npc-navigation-schemas";
import type { HandlerOpts, } from "./types";


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * NPC Navigation Routes.
 *
 * NPC autonomous movement, pathfinding, and location-based behavior backed by
 * `NpcNavigationService` (src/rpg/npc-navigation):
 *   GET  /api/rpg/npc-navigation/actors/:actorId/state?worldId=
 *   PUT  /api/rpg/npc-navigation/actors/:actorId/state
 *   POST /api/rpg/npc-navigation/actors/:actorId/pattern
 *   POST /api/rpg/npc-navigation/actors/:actorId/move
 *   POST /api/rpg/npc-navigation/worlds/:worldId/tick
 *
 * Actor-scoped routes are gated via `requireNsfwActorAccess`; the state
 * update and move routes additionally gate the body's world via
 * `requireWorldAccess`, and world-mutation routes via `requireWorldOwner`.
 */


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * NPC Navigation Routes.
 *
 * NPC autonomous movement, pathfinding, and location-based behavior backed by
 * `NpcNavigationService` (src/rpg/npc-navigation):
 *   GET  /api/rpg/npc-navigation/actors/:actorId/state?worldId=
 *   PUT  /api/rpg/npc-navigation/actors/:actorId/state
 *   POST /api/rpg/npc-navigation/actors/:actorId/pattern
 *   POST /api/rpg/npc-navigation/actors/:actorId/move
 *   POST /api/rpg/npc-navigation/worlds/:worldId/tick
 *
 * Actor-scoped routes are gated via `requireNsfwActorAccess`; the state
 * update and move routes additionally gate the body's world via
 * `requireWorldAccess`, and world-mutation routes via `requireWorldOwner`.
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * NPC Navigation Routes.
 *
 * NPC autonomous movement, pathfinding, and location-based behavior backed by
 * `NpcNavigationService` (src/rpg/npc-navigation):
 *   GET  /api/rpg/npc-navigation/actors/:actorId/state?worldId=
 *   PUT  /api/rpg/npc-navigation/actors/:actorId/state
 *   POST /api/rpg/npc-navigation/actors/:actorId/pattern
 *   POST /api/rpg/npc-navigation/actors/:actorId/move
 *   POST /api/rpg/npc-navigation/worlds/:worldId/tick
 *
 * Actor-scoped routes are gated via `requireNsfwActorAccess`; the state
 * update and move routes additionally gate the body's world via
 * `requireWorldAccess`, and world-mutation routes via `requireWorldOwner`.
 */


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * NPC Navigation Routes.
 *
 * NPC autonomous movement, pathfinding, and location-based behavior backed by
 * `NpcNavigationService` (src/rpg/npc-navigation):
 *   GET  /api/rpg/npc-navigation/actors/:actorId/state?worldId=
 *   PUT  /api/rpg/npc-navigation/actors/:actorId/state
 *   POST /api/rpg/npc-navigation/actors/:actorId/pattern
 *   POST /api/rpg/npc-navigation/actors/:actorId/move
 *   POST /api/rpg/npc-navigation/worlds/:worldId/tick
 *
 * Actor-scoped routes are gated via `requireNsfwActorAccess`; the state
 * update and move routes additionally gate the body's world via
 * `requireWorldAccess`, and world-mutation routes via `requireWorldOwner`.
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * NPC Navigation Routes.
 *
 * NPC autonomous movement, pathfinding, and location-based behavior backed by
 * `NpcNavigationService` (src/rpg/npc-navigation):
 *   GET  /api/rpg/npc-navigation/actors/:actorId/state?worldId=
 *   PUT  /api/rpg/npc-navigation/actors/:actorId/state
 *   POST /api/rpg/npc-navigation/actors/:actorId/pattern
 *   POST /api/rpg/npc-navigation/actors/:actorId/move
 *   POST /api/rpg/npc-navigation/worlds/:worldId/tick
 *
 * Actor-scoped routes are gated via `requireNsfwActorAccess`; the state
 * update and move routes additionally gate the body's world via
 * `requireWorldAccess`, and world-mutation routes via `requireWorldOwner`.
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * NPC Navigation Routes.
 *
 * NPC autonomous movement, pathfinding, and location-based behavior backed by
 * `NpcNavigationService` (src/rpg/npc-navigation):
 *   GET  /api/rpg/npc-navigation/actors/:actorId/state?worldId=
 *   PUT  /api/rpg/npc-navigation/actors/:actorId/state
 *   POST /api/rpg/npc-navigation/actors/:actorId/pattern
 *   POST /api/rpg/npc-navigation/actors/:actorId/move
 *   POST /api/rpg/npc-navigation/worlds/:worldId/tick
 *
 * Actor-scoped routes are gated via `requireNsfwActorAccess`; the state
 * update and move routes additionally gate the body's world via
 * `requireWorldAccess`, and world-mutation routes via `requireWorldOwner`.
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * NPC Navigation Routes.
 *
 * NPC autonomous movement, pathfinding, and location-based behavior backed by
 * `NpcNavigationService` (src/rpg/npc-navigation):
 *   GET  /api/rpg/npc-navigation/actors/:actorId/state?worldId=
 *   PUT  /api/rpg/npc-navigation/actors/:actorId/state
 *   POST /api/rpg/npc-navigation/actors/:actorId/pattern
 *   POST /api/rpg/npc-navigation/actors/:actorId/move
 *   POST /api/rpg/npc-navigation/worlds/:worldId/tick
 *
 * Actor-scoped routes are gated via `requireNsfwActorAccess`; the state
 * update and move routes additionally gate the body's world via
 * `requireWorldAccess`, and world-mutation routes via `requireWorldOwner`.
 */

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function npcNavigationRoutes({ database, }: HandlerOpts, prefix = "/api",): Elysia {
  const svc = (): NpcNavigationService => new NpcNavigationService(database,);
  const R = `${prefix}/rpg/npc-navigation`;

  return new Elysia({ name: "rpg-npc-navigation", },)
    // ── Get movement state ───────────────────────────────
    .get(`${R}/actors/:actorId/state`, async (ctx,) => {
      const userId = await requireNsfwActorAccess(
        database,
        ctx.params.actorId,
        requestAuth(ctx,) as Parameters<typeof requireNsfwActorAccess>[2],
      );

      if (typeof userId !== "string") { return userId; }
      try {
        const { worldId, } = ctx.query as { worldId: string };
        const state = await svc().getMovementState(ctx.params.actorId, worldId,);
        if (!state) { return notFoundResponse("Movement state",); }
        return jsonResponse(state,);
      } catch (error) {
        return internalError(log(), "Failed to get movement state", error,);
      }
    }, {
      params: t.Object({ actorId: t.String(), },),
      query: stateQuery,
      response: { 200: SuccessResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, },
      detail: {
        summary: "Get NPC movement state",
        description: "Get an NPC's current movement state in a world.",
        tags: ["RPG", "NPC Navigation",],
      },
    },)
    // ── Update movement state ────────────────────────────
    .put(`${R}/actors/:actorId/state`, async (ctx,) => {
      const userId = await requireNsfwActorAccess(
        database,
        ctx.params.actorId,
        requestAuth(ctx,) as Parameters<typeof requireNsfwActorAccess>[2],
      );

      if (typeof userId !== "string") { return userId; }
      try {
        const body = ctx.body as { worldId: string; updates: { currentLocationId?: string | null } };
        const worldErr = await requireWorldAccess(database, body.worldId, userId, requestAuth(ctx,).userRole ?? null,);
        if (worldErr) { return worldErr; }
        const nextLocationId = body.updates.currentLocationId;
        if (typeof nextLocationId === "string") {
          const current = await svc().getMovementState(ctx.params.actorId, body.worldId,);
          // No state row / no current location is a placement: adjacency is
          // skipped, but the destination must still live in this world.
          if (!current || nextLocationId !== current.currentLocationId) {
            const bypassDiscovery = (await requireWorldOwner(
              database,
              body.worldId,
              userId,
              requestAuth(ctx,).userRole ?? null,
            )) === null;

            await assertReachableHop(database, {
              worldId: body.worldId,
              fromId: current?.currentLocationId ?? null,
              toId: nextLocationId,
              actorId: ctx.params.actorId,
              bypassDiscovery,
            },);
          }
        }

        await svc().updateMovementState(ctx.params.actorId, body.worldId, body.updates as never,);
        return jsonResponse({ ok: true, },);
      } catch (error) {
        if (error instanceof LocationEdgeError) { return edgeErrorResponse(error,); }
        return internalError(log(), "Failed to update movement state", error,);
      }
    }, {
      params: t.Object({ actorId: t.String(), },),
      body: updateStateBody,
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Update NPC movement state",
        description: "Partially update an NPC's movement state in a world.",
        tags: ["RPG", "NPC Navigation",],
      },
    },)
    // ── Set movement pattern ─────────────────────────────
    .post(`${R}/actors/:actorId/pattern`, async (ctx,) => {
      const userId = await requireNsfwActorAccess(
        database,
        ctx.params.actorId,
        requestAuth(ctx,) as Parameters<typeof requireNsfwActorAccess>[2],
      );

      if (typeof userId !== "string") { return userId; }
      try {
        const body = ctx.body as {
          worldId: string;
          pattern: MovementPattern;
          config?: {
            patrolRoute?: string[];
            wanderRadius?: number;
            followTargetId?: string;
            speed?: number;
          };
        };

        const worldErr = await requireWorldAccess(database, body.worldId, userId, requestAuth(ctx,).userRole ?? null,);
        if (worldErr) { return worldErr; }

        const targetErr = await findInvalidPatternTarget(database, ctx.params.actorId, body.worldId, body.config,);
        if (targetErr) {
          return jsonError({ message: `${targetErr.field}: ${targetErr.message}`, status: HttpStatus.BadRequest, },);
        }

        await svc().setMovementPattern(ctx.params.actorId, body.worldId, body.pattern, body.config,);
        return jsonResponse({ ok: true, },);
      } catch (error) {
        return internalError(log(), "Failed to set movement pattern", error,);
      }
    }, {
      params: t.Object({ actorId: t.String(), },),
      body: patternBody,
      response: { 200: SuccessResponse, 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse, },
      detail: {
        summary: "Set NPC movement pattern",
        description: "Set the autonomous movement pattern for an NPC in a world.",
        tags: ["RPG", "NPC Navigation",],
      },
    },)
    // ── Move to location ─────────────────────────────────
    .post(`${R}/actors/:actorId/move`, async (ctx,) => {
      const userId = await requireNsfwActorAccess(
        database,
        ctx.params.actorId,
        requestAuth(ctx,) as Parameters<typeof requireNsfwActorAccess>[2],
      );

      if (typeof userId !== "string") { return userId; }
      try {
        const body = ctx.body as { worldId: string; targetLocationId: string };
        const worldErr = await requireWorldAccess(database, body.worldId, userId, requestAuth(ctx,).userRole ?? null,);
        if (worldErr) { return worldErr; }
        const result = await svc().moveToLocation(ctx.params.actorId, body.worldId, body.targetLocationId,);
        return jsonResponse(result,);
      } catch (error) {
        return internalError(log(), "Failed to move NPC", error,);
      }
    }, {
      params: t.Object({ actorId: t.String(), },),
      body: moveBody,
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Move NPC to location",
        description: "Move an NPC to a target location in a world.",
        tags: ["RPG", "NPC Navigation",],
      },
    },)
    // ── Process movement tick ────────────────────────────
    .post(`${R}/worlds/:worldId/tick`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const { userRole, } = requestAuth(ctx,);
      const denied = await requireWorldOwner(database, ctx.params.worldId, userId, userRole,);
      if (denied) { return denied; }
      try {
        const results = await svc().processMovementTick(ctx.params.worldId,);
        return jsonResponse({ results, },);
      } catch (error) {
        return internalError(log(), "Failed to process movement tick", error,);
      }
    }, {
      params: t.Object({ worldId: t.String(), },),
      response: { 200: SuccessResponse, 401: ErrorResponse, 403: ErrorResponse, },
      detail: {
        summary: "Process NPC movement tick",
        description: "Advance all NPCs in a world based on their movement patterns.",
        tags: ["RPG", "NPC Navigation",],
      },
    },);
}

/**
 * Map a destination-validation rejection to the player edge-hop's HTTP shape:
 * 404 for absent/locked destinations, 400 for cross-world (matches
 * `worlds/location-edges.ts`).
 * @param error the hop-validation rejection
 * @returns the mapped error response
 */
function edgeErrorResponse(error: LocationEdgeError,): Response {
  const status = error.code === "not-found" || error.code === "not-yet-discovered"
    ? HttpStatus.NotFound
    : HttpStatus.BadRequest;

  return jsonError({ message: error.message, status, },);
}

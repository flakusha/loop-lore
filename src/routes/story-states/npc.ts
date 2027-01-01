// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { ErrorResponse, Id, NpcStateBody, } from "../../validation/schemas";
import { requestAuth, } from "../http-utils/handler-context";
import { handleNpcsAtLocation, handleNpcState, handleNpcStates, } from "./handlers";

const npcStateRow = t.Object({
  id: t.String(),
  actor_id: t.String(),
  world_id: t.String(),
  location_id: t.Union([t.String(), t.Null(),],),
  health: t.Number(),
  mental_state: t.String(),
  knowledge: t.String(),
  relationships: t.String(),
  inventory: t.String(),
  schedule: t.String(),
  created_at: t.String(),
  updated_at: t.String(),
},);

const npcStatesListResponse = t.Object({ data: t.Array(npcStateRow,), },);

const npcStateResponse = t.Object({
  id: t.String(),
  actorId: t.String(),
  worldId: t.Optional(t.String(),),
  status: t.Optional(t.String(),),
},);

const npcsAtLocationResponse = t.Array(t.Object({
  actorId: t.String(),
  displayName: t.String(),
},),);

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { worlds: { ":worldId": { ...; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function storyNpcStateRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "story-states-npc", },)
    .get(`${prefix}/worlds/:worldId/npc-states`, async (ctx,) => {
      const { userId, userRole, } = requestAuth(ctx,);
      return handleNpcStates(database, ctx.params.worldId, userId, userRole,);
    }, {
      params: t.Object({ worldId: Id, },),
      response: {
        200: npcStatesListResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "List NPC states",
        description: "List every NPC state row in a world.",
        tags: ["Story States",],
      },
    },)
    .get(`${prefix}/worlds/:worldId/npc-states/:actorId`, async (ctx,) => {
      const { userId, userRole, } = requestAuth(ctx,);
      const { worldId, actorId, } = ctx.params;
      return handleNpcState(database, "GET", worldId, actorId, userId, userRole,);
    }, {
      params: t.Object({ worldId: Id, actorId: Id, },),
      response: {
        200: npcStateResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Get NPC state",
        description: "Get the current state of an NPC in a world.",
        tags: ["Story States",],
      },
    },)
    .put(`${prefix}/worlds/:worldId/npc-states/:actorId`, async (ctx,) => {
      const { userId, userRole, } = requestAuth(ctx,);
      const { worldId, actorId, } = ctx.params;
      return handleNpcState(database, "PUT", worldId, actorId, userId, userRole, ctx.body as Record<string, unknown>,);
    }, {
      params: t.Object({ worldId: Id, actorId: Id, },),
      body: NpcStateBody,
      response: {
        200: t.Any(),
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Update NPC state",
        description: "Update the state of an NPC in a world (location, status, mood, etc).",
        tags: ["Story States",],
      },
    },)
    .get(`${prefix}/worlds/:worldId/npcs-at/:locationId`, async (ctx,) => {
      const { userId, userRole, } = requestAuth(ctx,);
      const { worldId, locationId, } = ctx.params;
      return handleNpcsAtLocation(database, worldId, locationId, userId, userRole,);
    }, {
      params: t.Object({ worldId: Id, locationId: Id, },),
      response: {
        200: npcsAtLocationResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "List NPCs at location",
        description: "List all NPCs currently at a specific location in a world.",
        tags: ["Story States",],
      },
    },);
}

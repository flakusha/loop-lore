// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { ErrorResponse, Id, LocationStateBody, SuccessResponse, } from "../../validation/schemas";
import { requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { handleLocationState, } from "./handlers";

const locationStateResponse = t.Object({
  id: t.String(),
  locationId: t.String(),
  state: t.Record(t.String(), t.Any(),),
},);

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { locations: { ":id": { ...; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function storyLocationStateRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "story-states-location", },)
    .get(`${prefix}/locations/:id/state`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const { userRole, } = requestAuth(ctx,);
      return handleLocationState(database, "GET", ctx.params.id, userId, userRole,);
    }, {
      params: t.Object({ id: Id, },),
      response: {
        200: locationStateResponse,
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Get location state",
        description: "Get the current state of a location.",
        tags: ["Story States",],
      },
    },)
    .put(`${prefix}/locations/:id/state`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const { userRole, } = requestAuth(ctx,);
      return handleLocationState(
        database,
        "PUT",
        ctx.params.id,
        userId,
        userRole,
        ctx.body as Record<string, unknown>,
      );
    }, {
      params: t.Object({ id: Id, },),
      body: LocationStateBody,
      response: {
        200: SuccessResponse,
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "Update location state",
        description: "Update the state of a location (weather, time of day, events, etc).",
        tags: ["Story States",],
      },
    },);
}

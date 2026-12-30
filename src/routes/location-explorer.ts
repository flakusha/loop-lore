// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Location explorer + detail — read-only data feeds for the world location
// browser UI, mounted ONLY from the v1 barrel
// (`src/routes/v1/standalone-surface.ts`), which passes `/api/v1`.
// Reuses the existing `locations` + `location_states` tables and the
// existing location CRUD in routes/worlds.ts; this module exposes a capped
// tree feed (LOCATION_EXPLORER_MAX rows per table) + enriched detail.
import { Elysia, t, } from "elysia";
import { safeJsonParse, } from "../utils";
import { notFound, } from "../validation/middleware";
import { ErrorResponse, } from "../validation/schemas";
import { jsonResponse, requireUserId, } from "./http-utils";
import { type HandlerOpts, requestAuth, } from "./http-utils/handler-context";
import { requireWorldAccess, } from "./worlds/access";

/**
 * Hard cap on the explorer tree feed: `locations` and `location_states` each
 * return at most this many rows for a world. A huge world gets a deterministic
 * slice instead of dumping both tables unbounded (same 500-row ceiling as the
 * asset download-all cap in routes/assets.ts). No pagination — the explorer
 * consumes the whole list for its tree.
 */
export const LOCATION_EXPLORER_MAX = 500;

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { worlds: { ":worldId": { ...; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function locationExplorerRoutes(opts: HandlerOpts, prefix = "/api/v1",) {
  const { database, } = opts;

  return (
    new Elysia({ name: `location-explorer-${prefix}`, },)
      // ── Explore tree (capped locations + states, no paging) ─
      .get(
        `${prefix}/worlds/:worldId/location-explorer`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const worldId = ctx.params.worldId as string;
          const worldErr = await requireWorldAccess(database, worldId, userId, requestAuth(ctx,).userRole,);
          if (worldErr) { return worldErr; }

          const locations = await database
            .selectFrom("locations",)
            .selectAll()
            .where("world_id", "=", worldId,)
            .orderBy("name", "asc",)
            .orderBy("id", "asc",)
            .limit(LOCATION_EXPLORER_MAX,)
            .execute();

          const states = await database
            .selectFrom("location_states",)
            .selectAll()
            .where("world_id", "=", worldId,)
            .orderBy("location_id", "asc",)
            .orderBy("id", "asc",)
            .limit(LOCATION_EXPLORER_MAX,)
            .execute();

          return jsonResponse({ data: { locations, states, }, },);
        },
        {
          params: t.Object({ worldId: t.String(), },),
          response: {
            200: t.Any(),
            401: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
          detail: {
            summary: "Location explorer data",
            description:
              `Locations and location states for a world (capped at ${LOCATION_EXPLORER_MAX} rows each, no paging) to build the explorer tree.`,
            tags: ["Worlds", "Locations",],
          },
        },
      )
      // ── Location detail (resolved connections + states) ──
      .get(
        `${prefix}/worlds/:worldId/locations/:locId/details`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const worldId = ctx.params.worldId as string;
          const locId = ctx.params.locId as string;
          const worldErr = await requireWorldAccess(database, worldId, userId, requestAuth(ctx,).userRole,);
          if (worldErr) { return worldErr; }

          const location = await database
            .selectFrom("locations",)
            .selectAll()
            .where("id", "=", locId,)
            .where("world_id", "=", worldId,)
            .executeTakeFirst();

          if (!location) { return notFound("Location not found",); }

          const state = await database
            .selectFrom("location_states",)
            .selectAll()
            .where("location_id", "=", locId,)
            .where("world_id", "=", worldId,)
            .executeTakeFirst();

          // Resolve connection ids → { id, name } for display.
          const parsed = safeJsonParse<string[]>(location.connections,);
          const connectionIds = parsed.ok ? parsed.value : [];
          const connected = connectionIds.length > 0
            ? await database
              .selectFrom("locations",)
              .select(["id", "name",],)
              .where("id", "in", connectionIds,)
              .where("world_id", "=", worldId,)
              .execute()
            : [];

          const parent = location.parent_location_id
            ? await database
              .selectFrom("locations",)
              .select(["id", "name",],)
              .where("id", "=", location.parent_location_id,)
              .where("world_id", "=", worldId,)
              .executeTakeFirst() ?? null
            : null;

          return jsonResponse({ data: { ...location, state, connections: connected, parent, }, },);
        },
        {
          params: t.Object({ worldId: t.String(), locId: t.String(), },),
          response: {
            200: t.Any(),
            401: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
          detail: {
            summary: "Location detail",
            description: "A location with its state, resolved connection names, and parent.",
            tags: ["Worlds", "Locations",],
          },
        },
      )
  );
}

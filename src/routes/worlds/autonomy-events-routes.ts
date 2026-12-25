// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NPC action events read route for a world, moved verbatim out of
 * `autonomy-routes.ts` for the file-size gate.
 */

import { Elysia, t, } from "elysia";
import { parseIntOr, } from "../../utils/parse-number";
import { ErrorResponse, } from "../../validation/schemas";
import { extractAuth, jsonError, jsonResponse, routeAuthError, routeDetail, } from "../http-utils";
import { requireWorldOwner, } from "./access";
import type { HandleOpts, } from "./types";

/**
 * Owner-scoped NPC action events read for a world.
 *
 * @param opts the shared route handle (database, config)
 * @param prefix route prefix, injected by the worlds router
 * @returns the Elysia plugin exposing the autonomy events route
 */
export function autonomyEventsRoutes(opts: HandleOpts, prefix = "/api",) {
  const { database, } = opts;

  return new Elysia({ name: "worlds-autonomy-events", },)
    .get(
      `${prefix}/worlds/:worldId/autonomy/events`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const { worldId, } = ctx.params as { worldId: string };
        // Same owner gate as the autonomy read above: NPC action events
        // name actors and what they did, which is world-internal data.
        const denied = await requireWorldOwner(database, worldId, userId, userRole,);
        if (denied) { return denied; }

        const q = (ctx.query ?? {}) as { limit?: string };
        const limit = Math.min(500, Math.max(1, parseIntOr(q.limit ?? "", 100,),),);
        try {
          const rows = await database
            .selectFrom("npc_action_events",)
            .select([
              "id",
              "world_id",
              "chat_id",
              "tick_index",
              "kind",
              "actor_ref",
              "subject_ref",
              "summary",
              "created_at",
            ],)
            .where("world_id", "=", worldId,)
            .orderBy("created_at", "desc",)
            .orderBy("tick_index", "desc",)
            .orderBy("id", "desc",)
            .limit(limit,)
            .execute();

          return jsonResponse({
            events: rows.map((row,) => ({
              id: row.id,
              worldId: row.world_id,
              chatId: row.chat_id,
              tickIndex: row.tick_index,
              kind: row.kind,
              actorRef: row.actor_ref,
              subjectRef: row.subject_ref,
              summary: row.summary,
              createdAt: row.created_at,
            })),
          },);
        } catch (err) {
          return jsonError({
            message: `Failed to read NPC action events: ${String(err,)}`,
            status: 500,
          },);
        }
      },
      {
        query: t.Object({ limit: t.Optional(t.String(),), },),
        response: {
          200: t.Any(),
          ...routeAuthError(),
          403: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
          500: ErrorResponse,
        },
        ...routeDetail({
          summary: "List a world's recent NPC action events",
          description:
            "Returns the newest auditable npc.action events recorded by autonomy dispatch targets (world, tick, kind, actor/subject refs, summary), newest first. Owner-only, like the autonomy read.",
          tags: ["Worlds",],
        },),
      },
    );
}

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Timeline CRUD routes — world-scoped timeline branch management.
 *
 * Auth model (mirrors sibling worlds/locations routes):
 *   GET    (list)   — extractAuth → requireWorldAccess (returns 404 to
 *                     hide existence from non-members)
 *   POST   (create) — extractAuth → requireWorldOwner (returns 403)
 *   GET    (one)    — extractAuth → requireWorldAccess (404 to outsiders)
 *   PUT    (update) — extractAuth → requireWorldOwner (403)
 *   DELETE          — extractAuth → requireWorldOwner (403)
 *   POST   (:id/select) — extractAuth → requireWorldAccess: the caller's own
 *                     per-user view row (TASK-timeline-selection-api), not a
 *                     world mutation
 *
 * Unauthenticated callers MUST receive 401 on every verb.
 */
import { Elysia, t, } from "elysia";
import {
  badRequestResponse,
  extractAuth,
  jsonCreated,
  jsonResponse,
  notFoundResponse as notFound,
  unauthorizedResponse,
} from "../http-utils/index.js";
import { requireWorldAccess, requireWorldOwner, } from "./access";
import type { HandleOpts, } from "./types";

const worldParams = t.Object({ worldId: t.String(), },);
const timelineParams = t.Object({ worldId: t.String(), timelineId: t.String(), },);
const timelineCols = ["id", "world_id", "name", "description", "is_prime", "created_at",] as const;

/**
 * @param database
 * @param ctx
 * @param worldId
 * @param owner - owner-gated mutation vs plain world access
 * @returns the auth, or the error Response to send back
 */
async function timelineGate(
  database: HandleOpts["database"],
  ctx: unknown,
  worldId: string,
  owner: boolean,
): Promise<{ userId: string; userRole: string | null } | Response> {
  const auth = extractAuth(ctx,);
  if (!auth.userId) { return unauthorizedResponse(); }
  const err = owner
    ? await requireWorldOwner(database, worldId, auth.userId, auth.userRole,)
    : await requireWorldAccess(database, worldId, auth.userId, auth.userRole,);

  return err ?? { userId: auth.userId, userRole: auth.userRole, };
}

/**
 * @param opts
 * @returns the timeline id when it exists in this world
 */
async function timelineIdInWorld(
  { database, timelineId, worldId, }: {
    database: HandleOpts["database"];
    timelineId: string;
    worldId: string;
  },
) {
  return await database
    .selectFrom("world_timelines",)
    .select(["id",],)
    .where("id", "=", timelineId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();
}

/**
 * @param opts
 * @returns the full timeline row
 */
async function timelineRow(
  { database, timelineId, worldId, }: {
    database: HandleOpts["database"];
    timelineId: string;
    worldId?: string;
  },
) {
  let query = database
    .selectFrom("world_timelines",)
    .select(timelineCols,)
    .where("id", "=", timelineId,);

  if (worldId !== undefined) {
    query = query.where("world_id", "=", worldId,);
  }

  return await query.executeTakeFirst();
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { worlds: { ":worldId": { ...; }; }; }; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function timelinesRoutes(opts: HandleOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "worlds-timelines", },)
      // GET /worlds/:worldId/timelines — list all timelines for a world
      .get(
        `${prefix}/worlds/:worldId/timelines`,
        async (ctx,) => {
          const { worldId, } = ctx.params;
          const auth = await timelineGate(database, ctx, worldId, false,);
          if (auth instanceof Response) { return auth; }

          // One query: timeline rows plus a correlated event-count subquery.
          // The prime branch counts events tagged with the conventional
          // 'prime' slug even when its world_timelines row has a uuid id.
          const timelines = await database
            .selectFrom("world_timelines",)
            .select((eb,) => [
              ...timelineCols,
              eb
                .selectFrom("world_timeline_events",)
                .select((sub,) => sub.fn.countAll<string>().as("event_count",))
                .where("world_id", "=", worldId,)
                .where((web,) =>
                  web.or(
                    [
                      web.eb("timeline_id", "=", eb.ref("world_timelines.id",),),
                      web.and(
                        [
                          eb("world_timelines.is_prime", "=", 1,),
                          web.eb("timeline_id", "=", "prime",),
                        ],
                      ),
                    ],
                  )
                )
                .as("eventCount",),
            ])
            .where("world_id", "=", worldId,)
            .orderBy("is_prime", "desc",)
            .execute();

          const data = timelines.map((row,) => {
            return { ...row, eventCount: Number(row.eventCount,), };
          },);

          return jsonResponse({ data, },);
        },
        { params: worldParams, },
      )
      // POST /worlds/:worldId/timelines — create a new timeline branch
      .post(
        `${prefix}/worlds/:worldId/timelines`,
        async (ctx,) => {
          const { worldId, } = ctx.params;
          const auth = await timelineGate(database, ctx, worldId, true,);
          if (auth instanceof Response) { return auth; }
          const body = ctx.body as { name: string; description?: string };

          const id = crypto.randomUUID();
          await database
            .insertInto("world_timelines",)
            .values({
              id,
              world_id: worldId,
              name: body.name,
              description: body.description ?? null,
              is_prime: 0,
              created_at: new Date().toISOString(),
            },)
            .execute();

          const row = await timelineRow({ database, timelineId: id, },);

          return jsonCreated({ data: row, },);
        },
        {
          params: worldParams,
          body: t.Object({
            name: t.String({ minLength: 1, maxLength: 200, },),
            description: t.Optional(t.String({ maxLength: 1000, },),),
          },),
        },
      )
      // GET /worlds/:worldId/timelines/:timelineId — get one timeline
      .get(
        `${prefix}/worlds/:worldId/timelines/:timelineId`,
        async (ctx,) => {
          const { worldId, timelineId, } = ctx.params;
          const auth = await timelineGate(database, ctx, worldId, false,);
          if (auth instanceof Response) { return auth; }

          const row = await timelineRow({ database, timelineId, worldId, },);

          if (!row) { return notFound("Timeline not found",); }
          return jsonResponse({ data: row, },);
        },
        {
          params: timelineParams,
        },
      )
      // DELETE /worlds/:worldId/timelines/:timelineId — delete a non-prime timeline
      .delete(
        `${prefix}/worlds/:worldId/timelines/:timelineId`,
        async (ctx,) => {
          const { worldId, timelineId, } = ctx.params;
          const auth = await timelineGate(database, ctx, worldId, true,);
          if (auth instanceof Response) { return auth; }

          const row = await database
            .selectFrom("world_timelines",)
            .select(["is_prime",],)
            .where("id", "=", timelineId,)
            .where("world_id", "=", worldId,)
            .executeTakeFirst();

          if (!row) { return notFound("Timeline not found",); }
          if (row.is_prime) {
            return badRequestResponse("Cannot delete the prime timeline",);
          }

          await database
            .deleteFrom("world_timelines",)
            .where("id", "=", timelineId,)
            .execute();

          return new Response(null, { status: 204, },);
        },
        {
          params: timelineParams,
        },
      )
      // PUT /worlds/:worldId/timelines/:timelineId — update a timeline branch
      .put(
        `${prefix}/worlds/:worldId/timelines/:timelineId`,
        async (ctx,) => {
          const { worldId, timelineId, } = ctx.params;
          const auth = await timelineGate(database, ctx, worldId, true,);
          if (auth instanceof Response) { return auth; }
          const body = ctx.body as { name?: string; description?: string };

          // A body with no mutable fields would read as success while
          // changing nothing — reject it instead.
          if (body.name === undefined && body.description === undefined) {
            return badRequestResponse("Provide at least one of name or description",);
          }

          const existing = await timelineIdInWorld({ database, timelineId, worldId, },);

          if (!existing) { return notFound("Timeline not found",); }

          await database
            .updateTable("world_timelines",)
            .set({
              ...(body.name !== undefined ? { name: body.name, } : {}),
              ...(body.description !== undefined ? { description: body.description, } : {}),
            },)
            .where("id", "=", timelineId,)
            .where("world_id", "=", worldId,)
            .execute();

          const updated = await timelineRow({ database, timelineId, },);

          return jsonResponse({ data: updated, },);
        },
        {
          params: timelineParams,
          body: t.Object({
            name: t.Optional(t.String({ minLength: 1, maxLength: 200, },),),
            description: t.Optional(t.String({ maxLength: 1000, },),),
          },),
        },
      )
      // POST /worlds/:worldId/timelines/:timelineId/select — set the caller's
      // active timeline branch for this world
      .post(
        `${prefix}/worlds/:worldId/timelines/:timelineId/select`,
        async (ctx,) => {
          const { worldId, timelineId, } = ctx.params;
          const auth = await timelineGate(database, ctx, worldId, false,);
          if (auth instanceof Response) { return auth; }
          // A selection is the CALLER's view preference (one row per user per
          // world, TASK-timeline-selection-api), not a world mutation —
          // requireWorldAccess here, unlike the owner-gated create/update/
          // delete. Only the caller's own row is ever written.

          const branch = await timelineIdInWorld({ database, timelineId, worldId, },);

          if (!branch) { return notFound("Timeline not found",); }

          const selectedAt = new Date().toISOString();
          await database
            .insertInto("world_timeline_selections",)
            .values({
              user_id: auth.userId,
              world_id: worldId,
              timeline_id: timelineId,
              selected_at: selectedAt,
            },)
            .onConflict((oc,) =>
              oc
                .columns(["user_id", "world_id",],)
                .doUpdateSet({ timeline_id: timelineId, selected_at: selectedAt, },)
            )
            .execute();

          return jsonResponse({ data: { worldId, timelineId, }, },);
        },
        {
          params: timelineParams,
        },
      )
  );
}

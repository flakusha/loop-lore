// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Planning Routes
 *
 * REST API for plan items:
 *   GET    /api/plans              — list plan items for current user
 *   POST   /api/plans              — create a plan item
 *   GET    /api/plans/:id          — get a single plan item
 *   PATCH  /api/plans/:id          — update a plan item
 *   DELETE /api/plans/:id          — delete a plan item
 *   POST   /api/plans/:id/advance  — advance state machine
 *   POST   /api/plans/:id/links    — add a link between plan items
 *   GET    /api/plans/:id/links    — list links for a plan item
 *
 * Elysia plugin — uses auth guard for authentication (context.userId available).
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { checkChatAccess, } from "../chat/service";
import { PlanItemKind, PlanItemState, PlanLinkRelation, RecurrenceUnit, } from "../db/enums-story/plans";
import type { DB, } from "../db/schema";
import { TransitionError, } from "../db/state";
import { createPlanningService, type PlanningService, } from "../planning/service";
import { asError, } from "../utils";
import { ErrorResponse, SuccessResponse, } from "../validation/schemas";
import { extractAuth, jsonError, jsonResponse, requireUserId, } from "./http-utils";

const errorResponses = { 400: ErrorResponse, 401: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, };
const PlanItemResponseSchema = t.Object({
  id: t.String(),
  owner_id: t.String(),
  chat_id: t.Union([t.String(), t.Null(),],),
  title: t.String(),
  state: t.String(),
  kind: t.String(),
  position: t.Number(),
  parent_id: t.Union([t.String(), t.Null(),],),
  due_at: t.Union([t.String(), t.Null(),],),
  priority: t.Number(),
  recurrence_unit: t.Union([t.String(), t.Null(),],),
  recurrence_interval: t.Union([t.Number(), t.Null(),],),
  quest_id: t.Union([t.String(), t.Null(),],),
  created_at: t.String(),
  updated_at: t.String(),
},);

/**
 * @param opts
 * @param opts.database
 * @param prefix
 * @returns the mounted planning plugin
 */
export function planningRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  const service: PlanningService = createPlanningService(database,);

  /** Plan item by id, scoped to its owner — the 404 guard shared by the by-id handlers. */
  async function ownedPlan(ctx: { params: { id: string } }, userId: string,) {
    const item = await service.get(ctx.params.id,);
    if (!item || item.owner_id !== userId) {
      return jsonError("Not found", 404,);
    }

    return item;
  }

  return new Elysia({ name: "planning", },)
    .get(
      `${prefix}/plans`,
      async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (userId instanceof Response) { return userId; }
        const items = await service.list(userId,);
        return jsonResponse(items,);
      },
      {
        response: { 200: t.Array(PlanItemResponseSchema,), },
      },
    )
    .post(
      `${prefix}/plans`,
      async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (userId instanceof Response) { return userId; }
        const body = ctx.body as Record<string, unknown>;
        if (!body.title || typeof body.title !== "string") {
          return jsonError("title is required", 400,);
        }

        // Validate a concrete chat reference before the insert — an unknown
        // or inaccessible chat is a client error (400), not a foreign-key 500.
        const chatId = typeof body.chat_id === "string" && body.chat_id.length > 0
          ? body.chat_id
          : null;

        if (chatId && !chatId.startsWith("workflow:",)) {
          const { userRole, } = extractAuth(ctx,);
          const access = await checkChatAccess(database, chatId, userId, userRole,);
          if (!access.ok) {
            return jsonError("chat_id does not reference an accessible chat", 400,);
          }
        }

        try {
          const item = await service.create({
            owner_id: userId,
            title: body.title,
            chat_id: body.chat_id as string | null | undefined,
            kind: body.kind as PlanItemKind | undefined,
            position: body.position as number | undefined,
            parent_id: body.parent_id as string | null | undefined,
            due_at: body.due_at as string | null | undefined,
            priority: body.priority as number | undefined,
            recurrence_unit: body.recurrence_unit as RecurrenceUnit | null | undefined,
            recurrence_interval: body.recurrence_interval as number | null | undefined,
            quest_id: body.quest_id as string | null | undefined,
          },);

          return jsonResponse(item, 201,);
        } catch (err) {
          return jsonError(asError(err,).message, 400,);
        }
      },
      {
        body: t.Object({
          title: t.String(),
          chat_id: t.Optional(t.Union([t.String(), t.Null(),],),),
          kind: t.Optional(t.String(),),
          position: t.Optional(t.Number(),),
          parent_id: t.Optional(t.Union([t.String(), t.Null(),],),),
          due_at: t.Optional(t.Union([t.String(), t.Null(),],),),
          priority: t.Optional(t.Number(),),
          recurrence_unit: t.Optional(t.Union([t.String(), t.Null(),],),),
          recurrence_interval: t.Optional(t.Union([t.Number(), t.Null(),],),),
          quest_id: t.Optional(t.Union([t.String(), t.Null(),],),),
        },),
        response: {
          201: SuccessResponse,
          400: ErrorResponse,
          401: ErrorResponse,
        },
      },
    )
    .get(
      `${prefix}/plans/:id`,
      async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (userId instanceof Response) { return userId; }
        const item = await ownedPlan(ctx, userId,);
        if (item instanceof Response) { return item; }

        return jsonResponse(item,);
      },
      {
        response: { 200: PlanItemResponseSchema, ...errorResponses, },
      },
    )
    .patch(
      `${prefix}/plans/:id`,
      async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (userId instanceof Response) { return userId; }
        const existing = await ownedPlan(ctx, userId,);
        if (existing instanceof Response) { return existing; }

        const body = ctx.body as Record<string, unknown>;
        try {
          const item = await service.update(ctx.params.id, {
            title: body.title as string | undefined,
            kind: body.kind as PlanItemKind | undefined,
            position: body.position as number | undefined,
            parent_id: body.parent_id as string | null | undefined,
            due_at: body.due_at as string | null | undefined,
            priority: body.priority as number | undefined,
            recurrence_unit: body.recurrence_unit as RecurrenceUnit | null | undefined,
            recurrence_interval: body.recurrence_interval as number | null | undefined,
            quest_id: body.quest_id as string | null | undefined,
          },);

          if (!item) { return jsonError("Not found", 404,); }
          return jsonResponse(item,);
        } catch (err) {
          return jsonError(asError(err,).message, 400,);
        }
      },
      {
        body: t.Object({
          title: t.Optional(t.String(),),
          kind: t.Optional(t.String(),),
          position: t.Optional(t.Number(),),
          parent_id: t.Optional(t.Union([t.String(), t.Null(),],),),
          due_at: t.Optional(t.Union([t.String(), t.Null(),],),),
          priority: t.Optional(t.Number(),),
          recurrence_unit: t.Optional(t.Union([t.String(), t.Null(),],),),
          recurrence_interval: t.Optional(t.Union([t.Number(), t.Null(),],),),
          quest_id: t.Optional(t.Union([t.String(), t.Null(),],),),
        },),
        response: { 200: PlanItemResponseSchema, ...errorResponses, },
      },
    )
    .delete(
      `${prefix}/plans/:id`,
      async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (userId instanceof Response) { return userId; }
        const existing = await ownedPlan(ctx, userId,);
        if (existing instanceof Response) { return existing; }

        await service.delete(ctx.params.id,);
        return new Response(null, { status: 204, },);
      },
      { response: { 204: t.Void(), 401: ErrorResponse, 404: ErrorResponse, }, },
    )
    .post(
      `${prefix}/plans/:id/advance`,
      async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (userId instanceof Response) { return userId; }
        const existing = await ownedPlan(ctx, userId,);
        if (existing instanceof Response) { return existing; }

        const target = (ctx.body as { state: PlanItemState }).state;
        if (!Object.values(PlanItemState,).includes(target,)) {
          return jsonError("Invalid state", 400,);
        }

        try {
          const item = await service.advance(ctx.params.id, target,);
          if (!item) { return jsonError("Not found", 404,); }
          return jsonResponse(item,);
        } catch (err) {
          const conflict = err instanceof TransitionError;
          return jsonError(conflict ? asError(err,).message : "Internal server error", conflict ? 409 : 500,);
        }
      },
      {
        body: t.Object({ state: t.String(), },),
        response: { 200: PlanItemResponseSchema, ...errorResponses, 409: ErrorResponse, 500: ErrorResponse, },
      },
    )
    .post(
      `${prefix}/plans/:id/links`,
      async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (userId instanceof Response) { return userId; }
        const existing = await ownedPlan(ctx, userId,);
        if (existing instanceof Response) { return existing; }

        const body = ctx.body as Record<string, unknown>;
        const toId = body.to_id as string;
        const relation = body.relation as PlanLinkRelation;
        if (!toId || !relation) {
          return jsonError("to_id and relation are required", 400,);
        }

        const target = await service.get(toId,);
        if (!target || target.owner_id !== userId) {
          return jsonError("Target not found", 404,);
        }

        const link = await service.addLink(ctx.params.id, toId, relation,);
        return jsonResponse(link, 201,);
      },
      {
        body: t.Object({ to_id: t.String(), relation: t.String(), },),
        response: {
          201: SuccessResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          404: ErrorResponse,
        },
      },
    )
    .get(
      `${prefix}/plans/:id/links`,
      async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (userId instanceof Response) { return userId; }
        const existing = await ownedPlan(ctx, userId,);
        if (existing instanceof Response) { return existing; }

        const links = await service.listLinks(ctx.params.id,);
        return jsonResponse(links,);
      },
      {
        response: {
          200: t.Array(
            t.Object({ from_id: t.String(), to_id: t.String(), relation: t.String(), created_at: t.String(), },),
          ),
        },
      },
    );
}

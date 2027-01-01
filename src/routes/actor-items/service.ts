// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Actor Items Gameplay Routes
 *
 * Action endpoints layered over the generic actor-items CRUD:
 *   POST   /api/actors/:actorId/items/:itemId/equip      — equip item
 *   POST   /api/actors/:actorId/items/:itemId/unequip    — unequip item
 *   GET    /api/actors/:actorId/items/equipped           — list equipped
 *   GET    /api/actors/:actorId/items/carry              — weight/capacity
 *   POST   /api/actors/:actorId/items/:itemId/transfer   — move to another actor
 *   POST   /api/actors/:actorId/items/:itemId/use       — use a consumable outside battle
 *
 * All routes resolve ownership via the actor's `user_id`.
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { Db, } from "../../db";
import type { DB, } from "../../db/schema";
import { useConsumableOutsideBattle, } from "../../rpg/service/battles/items";
import { ActorItemsService, } from "../../services/actor-items";
import { type ActorItemError, } from "../../services/actor-items/errors";
import { can, } from "../../users/permissions";
import { ErrorResponse, Id, } from "../../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, notFoundResponse, } from "../http-utils";
import { withOwnerAuth, } from "../http-utils/auth-narrowing";
import { requestAuth, } from "../http-utils/handler-context";
import { taggedErrorBoundary, } from "../http-utils/tagged-boundary";
import type { ErrorStatusMap, } from "../http-utils/tagged-boundary";

const carryResponse = t.Object({
  carried: t.Number(),
  capacity: t.Number(),
  encumbrance: t.Union([t.Literal("light",), t.Literal("medium",), t.Literal("overloaded",),],),
},);

const actionResponse = t.Object({
  ok: t.Boolean(),
  itemId: t.Optional(t.String(),),
  transferred: t.Optional(t.Number(),),
  reason: t.Optional(t.String(),),
},);

const useResponse = t.Object({
  ok: t.Literal(true,),
  itemId: t.String(),
  name: t.String(),
  quantity: t.Number(),
  healed: t.Number(),
  hp: t.Number(),
  maxHp: t.Number(),
},);

const transferBody = t.Object({ toActorId: Id, quantity: t.Number(), },);

/**
 * HTTP status per tag — the routes-layer mapping. Exhaustive over the union:
 * a new variant without an entry here is a compile error, which is the
 * exhaustiveness guarantee the tagged family in
 * `src/services/actor-items/errors.ts` exists to provide.
 */
const ACTOR_ITEM_ERROR_STATUS: ErrorStatusMap<ActorItemError> = {
  "actor-item-not-found": HttpStatus.NotFound,
  "actor-item-not-equipable": HttpStatus.BadRequest,
  "actor-item-slot-conflict": HttpStatus.Conflict,
  "actor-item-affordance-denied": HttpStatus.Forbidden,
  "actor-item-self-transfer": HttpStatus.BadRequest,
  "actor-item-invalid-quantity": HttpStatus.BadRequest,
  "actor-item-insufficient-quantity": HttpStatus.BadRequest,
};

/**
 * Resolve the actor's owner; returns a denial Response or null when allowed.
 *
 * Ownership is either link, matching `resolveActorAccess`: `user_id` marks the
 * user's own persona, `owner_id` marks a companion character they own. Checking
 * only `user_id` denied companion characters on every gameplay route here.
 * `admin.character` bypasses, as in `checkActorOwnership` (`src/routes/actor-auth.ts`).
 * @param db
 * @param actorId
 * @param userId
 * @param userRole
 */
async function resolveActorOwner(
  db: Kysely<DB>,
  actorId: string,
  userId: string,
  userRole?: string | null,
): Promise<Response | null> {
  const actor = await db
    .selectFrom("actors",)
    .select(["user_id", "owner_id",],)
    .where("id", "=", actorId,)
    .executeTakeFirst();

  if (!actor) { return notFoundResponse("Actor",); }
  if (actor.user_id !== userId && actor.owner_id !== userId && !can(userRole, "admin.character",)) {
    return jsonError("Not allowed", 403,);
  }

  return null;
}

/**
 * Adapter: bind `database` and `actorId` into a (userId) => Promise<Response | null>.
 * @param db
 * @param actorId
 */
function actorOwnerCheck(
  db: Kysely<DB>,
  actorId: string,
): (userId: string, userRole?: string | null,) => Promise<Response | null> {
  return (userId, userRole,) => resolveActorOwner(db, actorId, userId, userRole,);
}

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function actorItemsGameplayRoutes({ database, }: { database: Db }, prefix = "/api",) {
  return (
    new Elysia({ name: "actor-items-gameplay", },)
      // Expected business denials arrive as thrown tagged errors (see
      // src/services/actor-items/errors.ts); this boundary maps each tag to
      // its HTTP status in one place and answers every other throw with a
      // logged, sanitized 500. Registered on the family instance, so it
      // scopes to the routes below and never swallows other families' errors.
      .onError(({ error, }: { error: unknown },) =>
        taggedErrorBoundary<ActorItemError>({
          module: "routes.actor-items",
          statusByTag: ACTOR_ITEM_ERROR_STATUS,
        },)(error,)
      )
      .post(`${prefix}/actors/:actorId/items/:itemId/equip`, async (ctx,) => {
        return withOwnerAuth(ctx, actorOwnerCheck(database, ctx.params.actorId,), async () => {
          const res = await new ActorItemsService(database,).equip(ctx.params.actorId, ctx.params.itemId,);
          return jsonResponse(res,);
        },);
      }, {
        params: t.Object({ actorId: Id, itemId: Id, },),
        response: {
          200: actionResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
        detail: {
          summary: "Equip actor item",
          description: "Equip an actor item, validating slot conflicts.",
          tags: ["Actor Items",],
        },
      },)
      .post(`${prefix}/actors/:actorId/items/:itemId/unequip`, async (ctx,) => {
        return withOwnerAuth(ctx, actorOwnerCheck(database, ctx.params.actorId,), async () => {
          const res = await new ActorItemsService(database,).unequip(ctx.params.actorId, ctx.params.itemId,);
          return jsonResponse(res,);
        },);
      }, {
        params: t.Object({ actorId: Id, itemId: Id, },),
        response: {
          200: actionResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
        detail: { summary: "Unequip actor item", description: "Unequip an actor item.", tags: ["Actor Items",], },
      },)
      .get(`${prefix}/actors/:actorId/items/equipped`, async (ctx,) => {
        return withOwnerAuth(ctx, actorOwnerCheck(database, ctx.params.actorId,), async () => {
          const items = await new ActorItemsService(database,).getEquipped(ctx.params.actorId,);
          return jsonResponse(items,);
        },);
      }, {
        params: t.Object({ actorId: Id, },),
        response: { 200: t.Any(), 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, },
        detail: {
          summary: "List equipped items",
          description: "List all items currently equipped by an actor.",
          tags: ["Actor Items",],
        },
      },)
      .get(`${prefix}/actors/:actorId/items/carry`, async (ctx,) => {
        return withOwnerAuth(ctx, actorOwnerCheck(database, ctx.params.actorId,), async () => {
          const status = await new ActorItemsService(database,).getCarryStatus(ctx.params.actorId,);
          return jsonResponse(status,);
        },);
      }, {
        params: t.Object({ actorId: Id, },),
        response: { 200: carryResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, },
        detail: {
          summary: "Actor carry status",
          description: "Current carried weight, capacity, and encumbrance for an actor.",
          tags: ["Actor Items",],
        },
      },)
      .post(`${prefix}/actors/:actorId/items/:itemId/transfer`, async (ctx,) => {
        return withOwnerAuth(ctx, actorOwnerCheck(database, ctx.params.actorId,), async (userId,) => {
          const { toActorId, quantity, } = ctx.body as { toActorId: string; quantity: number };
          // The destination receives a new or stacked inventory row, so it needs
          // the same owner gate as the source. The shared check also answers an
          // unknown target with 404 instead of leaving an orphaned item row.
          const targetDenied = await resolveActorOwner(database, toActorId, userId, requestAuth(ctx,).userRole,);
          if (targetDenied) { return targetDenied; }
          const res = await new ActorItemsService(database,).transfer(
            ctx.params.actorId,
            toActorId,
            ctx.params.itemId,
            quantity,
          );

          return jsonResponse(res,);
        },);
      }, {
        params: t.Object({ actorId: Id, itemId: Id, },),
        body: transferBody,
        response: {
          200: actionResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
        detail: {
          summary: "Transfer actor item",
          description: "Transfer an item between two actors.",
          tags: ["Actor Items",],
        },
      },)
      .post(`${prefix}/actors/:actorId/items/:itemId/use`, async (ctx,) => {
        return withOwnerAuth(ctx, actorOwnerCheck(database, ctx.params.actorId,), async () => {
          const res = await useConsumableOutsideBattle({ database, }, {
            actorId: ctx.params.actorId,
            itemId: ctx.params.itemId,
          },);

          if (!res.ok) {
            const conflict = res.reason === "conflict";
            return jsonError(
              res.reason === "no-stats"
                ? "Actor has no character stats"
                : conflict
                ? "Item was modified concurrently"
                : "No usable item for this actor",
              conflict ? HttpStatus.Conflict : HttpStatus.BadRequest,
            );
          }

          return jsonResponse({
            ok: true,
            itemId: res.itemId,
            name: res.name,
            quantity: res.quantity,
            healed: res.healed,
            hp: res.hp,
            maxHp: res.maxHp,
          },);
        },);
      }, {
        params: t.Object({ actorId: Id, itemId: Id, },),
        response: {
          200: useResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
        detail: {
          summary: "Use actor item outside battle",
          description:
            "Apply a consumable's on-use heal to the actor and spend one unit atomically. Send X-Request-Id or Idempotency-Key so a retry replays instead of double-consuming.",
          tags: ["Actor Items",],
        },
      },)
  );
}

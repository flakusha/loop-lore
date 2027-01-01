// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { TradeLine, } from "../../services/trade";
import { ErrorResponse, Id, } from "../../validation/schemas";
import { resolveActorAccess, } from "../actor-access";
import { badRequestResponse, jsonResponse, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { requireUserId, } from "../http-utils/responses";
import type { TradeRoutesOptions, } from "./shared";
import { executeResponse, requireTradeWorldAccess, tradeLineSchema, } from "./shared";

/**
 * Trade offer routes — create, list, accept and cancel pending offers.
 * The buyer proposes items + gold; a pending offer is accepted by the seller,
 * a countered offer by the buyer; only the creator cancels.
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { worlds: { ":worldId": { ...; }; }; }; } & { ...; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function tradeOfferRoutes(opts: TradeRoutesOptions, prefix = "/api",) {
  return (
    new Elysia({ name: "trade-offers", },)
      // ── Trade Offers ────────────────────────────────────────
      .post(`${prefix}/worlds/:worldId/trade/offers`, async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        const worldErr = await requireTradeWorldAccess(
          opts,
          ctx.params.worldId,
          userId,
          requestAuth(ctx,).userRole,
        );

        if (worldErr) { return worldErr; }
        const body = ctx.body as {
          buyerActorId: string;
          sellerActorId: string;
          buyerItems: TradeLine[];
          price: number;
        };

        const denied = await resolveActorAccess(opts.database, body.buyerActorId, userId,);
        if (denied) { return denied; }
        const sellerDenied = await resolveActorAccess(opts.database, body.sellerActorId, userId,);
        if (sellerDenied) { return sellerDenied; }
        const id = await opts.svc().createOffer({
          worldId: ctx.params.worldId,
          buyerActorId: body.buyerActorId,
          sellerActorId: body.sellerActorId,
          buyerItems: body.buyerItems,
          price: body.price,
        },);

        return jsonResponse({ ok: true, offerId: id, },);
      }, {
        params: t.Object({ worldId: Id, },),
        body: t.Object({
          buyerActorId: Id,
          sellerActorId: Id,
          buyerItems: t.Array(tradeLineSchema,),
          price: t.Integer({ minimum: 0, },),
        },),
        response: {
          200: t.Object({ ok: t.Boolean(), offerId: Id, },),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Create trade offer",
          description: "Create a pending trade offer. The buyer proposes items + gold to a seller.",
          tags: ["Trade",],
        },
      },)
      .get(`${prefix}/worlds/:worldId/trade/offers`, async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        const worldErr = await requireTradeWorldAccess(
          opts,
          ctx.params.worldId,
          userId,
          requestAuth(ctx,).userRole,
        );

        if (worldErr) { return worldErr; }
        const actorId = ctx.query.actorId as string;
        if (!actorId) { return badRequestResponse("actorId query param required",); }
        const denied = await resolveActorAccess(opts.database, actorId, userId,);
        if (denied) { return denied; }
        const offers = await opts.svc().listOffers(ctx.params.worldId, actorId,);
        return jsonResponse({ offers, },);
      }, {
        params: t.Object({ worldId: Id, },),
        query: t.Object({ actorId: Id, },),
        response: {
          200: t.Object({
            offers: t.Array(
              t.Object({
                id: Id,
                buyerActorId: Id,
                sellerActorId: t.Union([Id, t.Null(),],),
                price: t.Integer(),
                items: t.Array(tradeLineSchema,),
                sellerItems: t.Array(tradeLineSchema,),
                status: t.String(),
                deadline: t.Union([t.String(), t.Null(),],),
                createdAt: t.String(),
              },),
            ),
          },),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "List trade offers",
          description: "List pending trade offers for an actor (as buyer or seller).",
          tags: ["Trade",],
        },
      },)
      .post(`${prefix}/worlds/:worldId/trade/offers/:offerId/accept`, async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        const worldErr = await requireTradeWorldAccess(
          opts,
          ctx.params.worldId,
          userId,
          requestAuth(ctx,).userRole,
        );

        if (worldErr) { return worldErr; }
        const body = ctx.body as { actorId: string };
        const denied = await resolveActorAccess(opts.database, body.actorId, userId,);
        if (denied) { return denied; }
        const res = await opts.svc().acceptOffer(
          ctx.params.offerId,
          body.actorId,
          ctx.params.worldId,
        );

        if (!res.success) { return badRequestResponse(res.reason ?? "Accept failed",); }
        return jsonResponse({ ok: true, ...res, },);
      }, {
        params: t.Object({ worldId: Id, offerId: Id, },),
        body: t.Object({ actorId: Id, },),
        response: {
          200: executeResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Accept trade offer",
          description: "Accept a pending offer (seller accepts) or a countered offer (buyer accepts).",
          tags: ["Trade",],
        },
      },)
      .post(`${prefix}/worlds/:worldId/trade/offers/:offerId/counter`, async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        const worldErr = await requireTradeWorldAccess(
          opts,
          ctx.params.worldId,
          userId,
          requestAuth(ctx,).userRole,
        );

        if (worldErr) { return worldErr; }
        const body = ctx.body as {
          counterActorId: string;
          buyerItems?: TradeLine[];
          sellerItems?: TradeLine[];
          price?: number;
        };

        const denied = await resolveActorAccess(opts.database, body.counterActorId, userId,);
        if (denied) { return denied; }
        const res = await opts.svc().counterOffer({
          offerId: ctx.params.offerId,
          counterActorId: body.counterActorId,
          worldId: ctx.params.worldId,
          buyerItems: body.buyerItems,
          sellerItems: body.sellerItems,
          price: body.price,
        },);

        if (!res.success) { return badRequestResponse(res.reason ?? "Counter failed",); }
        return jsonResponse({ ok: true, },);
      }, {
        params: t.Object({ worldId: Id, offerId: Id, },),
        body: t.Object({
          counterActorId: Id,
          buyerItems: t.Optional(t.Array(tradeLineSchema,),),
          sellerItems: t.Optional(t.Array(tradeLineSchema,),),
          price: t.Optional(t.Integer({ minimum: 0, },),),
        },),
        response: {
          200: t.Object({ ok: t.Boolean(), },),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Counter trade offer",
          description: "Counter a pending offer with revised terms.",
          tags: ["Trade",],
        },
      },)
      .post(`${prefix}/worlds/:worldId/trade/offers/:offerId/cancel`, async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        const worldErr = await requireTradeWorldAccess(
          opts,
          ctx.params.worldId,
          userId,
          requestAuth(ctx,).userRole,
        );

        if (worldErr) { return worldErr; }
        const body = ctx.body as { buyerActorId: string };
        const denied = await resolveActorAccess(opts.database, body.buyerActorId, userId,);
        if (denied) { return denied; }
        const res = await opts.svc().cancelOffer(
          ctx.params.offerId,
          body.buyerActorId,
          ctx.params.worldId,
        );

        if (!res.success) { return badRequestResponse(res.reason ?? "Cancel failed",); }
        return jsonResponse({ ok: true, },);
      }, {
        params: t.Object({ worldId: Id, offerId: Id, },),
        body: t.Object({ buyerActorId: Id, },),
        response: {
          200: t.Object({ ok: t.Boolean(), },),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Cancel trade offer",
          description: "Cancel a pending trade offer. Only the offer creator can cancel.",
          tags: ["Trade",],
        },
      },)
  );
}

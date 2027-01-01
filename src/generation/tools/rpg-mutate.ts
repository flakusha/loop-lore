// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 270
// Cohesive mutating RPG tools (currency transfer + trade-offer lifecycle) sharing actor/world gating helpers.

/**
 * Mutating RPG mechanic tools for autonomous LLM actors.
 *
 * All tools:
 * - require ToolExecutionContext (chat/actor/db)
 * - resolve world via chat and enforce chat participation
 * - fail closed when RPG/mechanic is disabled
 * - act as the calling actor (ctx.actorId) to prevent impersonation
 */
import type { ToolDefinition, ToolExecutionContext, ToolResult, } from "../../plugins/types";
import { checkMechanicEnabled, RpgMechanic, } from "../../rpg/service/world-gate";
import { OfferService, } from "../../services/trade/lifecycle";
import type { TradeLine, } from "../../services/trade/types";
import { jsonStringifyOr, uid, } from "../../utils";
import { resolveWorldId, } from "./create-wizard-utils";

export const RPG_TRANSFER_CURRENCY = "rpg_transfer_currency";
export const RPG_TRADE_OFFER_CREATE = "rpg_trade_offer_create";
export const RPG_TRADE_OFFER_ACCEPT = "rpg_trade_offer_accept";
export const RPG_TRADE_OFFER_CANCEL = "rpg_trade_offer_cancel";

type ResolvedActor = { ok: true; actorId: string } | { ok: false; result: ToolResult };

function err(content: Record<string, unknown>,): ToolResult {
  return { content: jsonStringifyOr(content,), isError: true, };
}

function asTrimmedString(value: unknown,): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asPositiveInt(value: unknown,): number | null {
  return typeof value === "number" && Number.isInteger(value,) && value > 0 ? value : null;
}

async function resolveActor(
  ctx: ToolExecutionContext,
  actorId: string,
): Promise<ResolvedActor> {
  const participant = await ctx.db
    .selectFrom("chat_participants",)
    .select("actor_id",)
    .where("chat_id", "=", ctx.chatId,)
    .where("actor_id", "=", actorId,)
    .executeTakeFirst();

  if (!participant) {
    return { ok: false, result: err({ error: `actor "${actorId}" is not a participant of this chat`, },), };
  }

  return { ok: true, actorId, };
}

async function resolveActingActor(ctx: ToolExecutionContext,): Promise<ResolvedActor> {
  const actorId = asTrimmedString(ctx.actorId,) ?? "";
  if (!actorId) {
    return { ok: false, result: err({ error: "tool context must provide actorId", },), };
  }

  return resolveActor(ctx, actorId,);
}

async function resolveMechanicWorld(
  ctx: ToolExecutionContext,
  mechanic: RpgMechanic,
  reason: string,
): Promise<{ ok: true; worldId: string } | { ok: false; result: ToolResult }> {
  const world = await resolveWorldId(ctx.db, { chatId: ctx.chatId, actorId: ctx.actorId, },);
  if (!world.ok) {
    return { ok: false, result: err({ error: world.message, },), };
  }

  const gate = await checkMechanicEnabled(ctx.db, world.worldId, mechanic,);
  if (!gate.allowed) {
    return {
      ok: false,
      result: err({ error: gate.reason ?? `RPG ${mechanic} is disabled for this world`, reason, },),
    };
  }

  return { ok: true, worldId: world.worldId, };
}

export const rpgTransferCurrencyTool: ToolDefinition = {
  name: RPG_TRANSFER_CURRENCY,
  description:
    "Transfer currency from the acting actor to another chat participant in the current world. Mutating. Fails when RPG economy is disabled, balance is insufficient, or actors are not chat participants.",
  parameters: {
    type: "object",
    properties: {
      toActorId: { type: "string", description: "Recipient actor id (must be a chat participant).", },
      currency: { type: "string", description: "Currency type (e.g. gold).", },
      amount: { type: "integer", description: "Positive integer amount to transfer.", },
    },
    required: ["toActorId", "currency", "amount",],
    additionalProperties: false,
  },
  handler: async (params, ctx,): Promise<ToolResult> => {
    if (!ctx) { return err({ error: "rpg_transfer_currency requires generation context", },); }
    const world = await resolveMechanicWorld(ctx, RpgMechanic.Economy, "rpg_economy_disabled",);
    if (!world.ok) { return world.result; }
    const from = await resolveActingActor(ctx,);
    if (!from.ok) { return from.result; }

    const toActorId = asTrimmedString(params.toActorId,);
    const currency = asTrimmedString(params.currency,);
    const amount = asPositiveInt(params.amount,);
    if (!toActorId) { return err({ error: "toActorId is required", },); }
    if (!currency) { return err({ error: "currency is required", },); }
    if (amount == null) { return err({ error: "amount must be a positive integer", },); }
    if (toActorId === from.actorId) { return err({ error: "cannot transfer currency to self", },); }

    const to = await resolveActor(ctx, toActorId,);
    if (!to.ok) { return to.result; }

    const result = await ctx.db.transaction().execute(async (trx,) => {
      const sender = await trx.selectFrom("actor_currencies",)
        .select(["id", "balance",],)
        .where("actor_id", "=", from.actorId,)
        .where("world_id", "=", world.worldId,)
        .where("currency_type", "=", currency,)
        .executeTakeFirst();

      const balance = typeof sender?.balance === "number" ? sender.balance : 0;
      if (!sender || balance < amount) {
        return { ok: false as const, error: "insufficient balance", balance, };
      }

      const receiver = await trx.selectFrom("actor_currencies",)
        .select(["id", "balance",],)
        .where("actor_id", "=", toActorId,)
        .where("world_id", "=", world.worldId,)
        .where("currency_type", "=", currency,)
        .executeTakeFirst();

      await trx.updateTable("actor_currencies",)
        .set({ balance: balance - amount, updated_at: new Date().toISOString(), },)
        .where("id", "=", sender.id,)
        .execute();

      if (receiver) {
        const receiverBalance = typeof receiver.balance === "number" ? receiver.balance : 0;
        await trx.updateTable("actor_currencies",)
          .set({ balance: receiverBalance + amount, updated_at: new Date().toISOString(), },)
          .where("id", "=", receiver.id,)
          .execute();
      } else {
        const now = new Date().toISOString();
        await trx.insertInto("actor_currencies",).values({
          id: uid(),
          actor_id: toActorId,
          world_id: world.worldId,
          currency_type: currency,
          balance: amount,
          created_at: now,
          updated_at: now,
        },).execute();
      }

      return { ok: true as const, fromBalance: balance - amount, };
    },);

    if (!result.ok) {
      return err({ error: result.error, balance: result.balance, currency, },);
    }

    return {
      content: jsonStringifyOr({
        ok: true,
        fromActorId: from.actorId,
        toActorId,
        currency,
        amount,
        fromBalance: result.fromBalance,
      },),
    };
  },
};

function parseBuyerItems(value: unknown,): TradeLine[] {
  if (!Array.isArray(value,)) { return []; }
  const items: TradeLine[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") { continue; }
    const itemId = "itemId" in entry ? asTrimmedString(entry.itemId,) : null;
    const quantity = "quantity" in entry ? asPositiveInt(entry.quantity,) : null;
    if (itemId && quantity) { items.push({ worldItemId: itemId, quantity, },); }
  }

  return items;
}

export const rpgTradeOfferCreateTool: ToolDefinition = {
  name: RPG_TRADE_OFFER_CREATE,
  description:
    "Create a trade offer from the acting actor (buyer) to another chat participant (seller). Mutating. Fails when RPG trading is disabled.",
  parameters: {
    type: "object",
    properties: {
      sellerActorId: { type: "string", description: "Seller actor id (chat participant).", },
      price: { type: "integer", description: "Offered payment amount (integer).", },
      buyerItems: {
        type: "array",
        description: "Optional items offered by buyer as [{itemId, quantity}].",
        items: {
          type: "object",
          properties: { itemId: { type: "string", }, quantity: { type: "integer", }, },
          required: ["itemId", "quantity",],
          additionalProperties: false,
        },
      },
    },
    required: ["sellerActorId", "price",],
    additionalProperties: false,
  },
  handler: async (params, ctx,): Promise<ToolResult> => {
    if (!ctx) { return err({ error: "rpg_trade_offer_create requires generation context", },); }
    const world = await resolveMechanicWorld(ctx, RpgMechanic.Trading, "rpg_trading_disabled",);
    if (!world.ok) { return world.result; }
    const from = await resolveActingActor(ctx,);
    if (!from.ok) { return from.result; }

    const sellerActorId = asTrimmedString(params.sellerActorId,);
    const price = typeof params.price === "number" && Number.isInteger(params.price,) && params.price >= 0
      ? params.price
      : null;

    if (!sellerActorId) { return err({ error: "sellerActorId is required", },); }
    if (price == null) { return err({ error: "price must be a non-negative integer", },); }
    const seller = await resolveActor(ctx, sellerActorId,);
    if (!seller.ok) { return seller.result; }

    const buyerItems = parseBuyerItems(params.buyerItems,);

    const svc = new OfferService(ctx.db,);
    const offerId = await svc.createOffer({
      worldId: world.worldId,
      buyerActorId: from.actorId,
      sellerActorId,
      buyerItems,
      price,
    },);

    return { content: jsonStringifyOr({ ok: true, offerId, buyerActorId: from.actorId, sellerActorId, price, },), };
  },
};

export const rpgTradeOfferAcceptTool: ToolDefinition = {
  name: RPG_TRADE_OFFER_ACCEPT,
  description:
    "Accept an open trade offer as the acting actor (seller for pending offers, buyer for countered offers). Mutating. Fails when RPG trading is disabled.",
  parameters: {
    type: "object",
    properties: {
      offerId: { type: "string", description: "Trade offer id.", },
    },
    required: ["offerId",],
    additionalProperties: false,
  },
  handler: async (params, ctx,): Promise<ToolResult> => {
    if (!ctx) { return err({ error: "rpg_trade_offer_accept requires generation context", },); }
    const world = await resolveMechanicWorld(ctx, RpgMechanic.Trading, "rpg_trading_disabled",);
    if (!world.ok) { return world.result; }
    const actor = await resolveActingActor(ctx,);
    if (!actor.ok) { return actor.result; }

    const offerId = asTrimmedString(params.offerId,);
    if (!offerId) { return err({ error: "offerId is required", },); }

    const svc = new OfferService(ctx.db,);
    const result = await svc.acceptOffer(offerId, actor.actorId, world.worldId,);
    if (!result.success) {
      return err({ error: result.reason ?? "offer accept failed", reason: "trade_accept_failed", },);
    }

    return { content: jsonStringifyOr({ ok: true, ...result, },), };
  },
};

export const rpgTradeOfferCancelTool: ToolDefinition = {
  name: RPG_TRADE_OFFER_CANCEL,
  description: "Cancel an open trade offer as the acting actor. Mutating. Fails when RPG trading is disabled.",
  parameters: {
    type: "object",
    properties: {
      offerId: { type: "string", description: "Trade offer id.", },
    },
    required: ["offerId",],
    additionalProperties: false,
  },
  handler: async (params, ctx,): Promise<ToolResult> => {
    if (!ctx) { return err({ error: "rpg_trade_offer_cancel requires generation context", },); }
    const world = await resolveMechanicWorld(ctx, RpgMechanic.Trading, "rpg_trading_disabled",);
    if (!world.ok) { return world.result; }
    const actor = await resolveActingActor(ctx,);
    if (!actor.ok) { return actor.result; }

    const offerId = asTrimmedString(params.offerId,);
    if (!offerId) { return err({ error: "offerId is required", },); }

    const svc = new OfferService(ctx.db,);
    const result = await svc.cancelOffer(offerId, actor.actorId, world.worldId,);
    if (!result.success) {
      return err({ error: result.reason ?? "offer cancel failed", reason: "trade_cancel_failed", },);
    }

    return { content: jsonStringifyOr({ ok: true, offerId, },), };
  },
};

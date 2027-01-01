// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only RPG mechanic tools for autonomous LLM actors:
 * - rpg_inventory_list: list an actor's carried items
 * - rpg_trade_balance: list an actor's currency balances
 * - rpg_trade_offers: list trade offers involving an actor
 *
 * All require generation ToolExecutionContext (chat/actor/db), resolve the
 * chat's world, enforce chat participation, and fail closed when RPG/mechanic
 * is disabled.
 */
import type { ToolDefinition, ToolExecutionContext, ToolResult, } from "../../plugins/types";
import { checkMechanicEnabled, RpgMechanic, } from "../../rpg/service/world-gate";
import { listOffers, } from "../../services/trade/counter";
import { jsonStringifyOr, } from "../../utils";
import { resolveWorldId, } from "./create-wizard-utils";

export const RPG_INVENTORY_LIST = "rpg_inventory_list";
export const RPG_TRADE_BALANCE = "rpg_trade_balance";
export const RPG_TRADE_OFFERS = "rpg_trade_offers";

type ResolvedActor = { ok: true; actorId: string } | { ok: false; result: ToolResult };

function err(content: Record<string, unknown>,): ToolResult {
  return { content: jsonStringifyOr(content,), isError: true, };
}

async function resolveTargetActor(
  ctx: ToolExecutionContext,
  params: Record<string, unknown>,
): Promise<ResolvedActor> {
  const raw = params.actor;
  const actorId = typeof raw === "string" && raw.trim().length > 0
    ? raw.trim()
    : (typeof ctx.actorId === "string" ? ctx.actorId.trim() : "");

  if (!actorId) {
    return { ok: false, result: err({ error: "actor is required (or tool context must provide actorId)", },), };
  }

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

function asLimit(value: unknown, fallback = 50,): number {
  if (typeof value !== "number" || !Number.isInteger(value,)) { return fallback; }
  if (value < 1) { return 1; }
  if (value > 200) { return 200; }
  return value;
}

export const rpgInventoryListTool: ToolDefinition = {
  name: RPG_INVENTORY_LIST,
  description:
    "List an actor's RPG inventory in the current chat world (item name, quantity, equipped, instance id). Read-only. Fails when RPG economy is disabled.",
  parameters: {
    type: "object",
    properties: {
      actor: { type: "string", description: "Actor id to inspect. Defaults to the acting actor.", },
      limit: { type: "integer", description: "Max items to return (1-200, default 50).", },
    },
    additionalProperties: false,
  },
  handler: async (params, ctx,): Promise<ToolResult> => {
    if (!ctx) { return err({ error: "rpg_inventory_list requires generation context", },); }
    const world = await resolveMechanicWorld(ctx, RpgMechanic.Economy, "rpg_economy_disabled",);
    if (!world.ok) { return world.result; }
    const target = await resolveTargetActor(ctx, params,);
    if (!target.ok) { return target.result; }

    const rows = await ctx.db
      .selectFrom("actor_items as ai",)
      .innerJoin("items as i", "i.id", "ai.item_id",)
      .select([
        "ai.id as actor_item_id",
        "ai.item_id as item_id",
        "i.name as name",
        "ai.quantity as quantity",
        "ai.equipped as equipped",
      ],)
      .where("ai.actor_id", "=", target.actorId,)
      .orderBy("i.name", "asc",)
      .limit(asLimit(params.limit,),)
      .execute();

    return {
      content: jsonStringifyOr({
        ok: true,
        actorId: target.actorId,
        worldId: world.worldId,
        items: rows,
      },),
    };
  },
};

export const rpgTradeBalanceTool: ToolDefinition = {
  name: RPG_TRADE_BALANCE,
  description:
    "List an actor's RPG currency balances in the current chat world. Read-only. Fails when RPG economy is disabled.",
  parameters: {
    type: "object",
    properties: {
      actor: { type: "string", description: "Actor id to inspect. Defaults to the acting actor.", },
    },
    additionalProperties: false,
  },
  handler: async (params, ctx,): Promise<ToolResult> => {
    if (!ctx) { return err({ error: "rpg_trade_balance requires generation context", },); }
    const world = await resolveMechanicWorld(ctx, RpgMechanic.Economy, "rpg_economy_disabled",);
    if (!world.ok) { return world.result; }
    const target = await resolveTargetActor(ctx, params,);
    if (!target.ok) { return target.result; }

    const rows = await ctx.db
      .selectFrom("actor_currencies",)
      .select(["id", "currency_type", "balance",],)
      .where("actor_id", "=", target.actorId,)
      .where("world_id", "=", world.worldId,)
      .orderBy("currency_type", "asc",)
      .execute();

    return {
      content: jsonStringifyOr({
        ok: true,
        actorId: target.actorId,
        worldId: world.worldId,
        balances: rows,
      },),
    };
  },
};

export const rpgTradeOffersTool: ToolDefinition = {
  name: RPG_TRADE_OFFERS,
  description:
    "List RPG trade offers involving an actor in the current chat world. Read-only. Fails when RPG trading is disabled.",
  parameters: {
    type: "object",
    properties: {
      actor: { type: "string", description: "Actor id to inspect. Defaults to the acting actor.", },
    },
    additionalProperties: false,
  },
  handler: async (params, ctx,): Promise<ToolResult> => {
    if (!ctx) { return err({ error: "rpg_trade_offers requires generation context", },); }
    const world = await resolveMechanicWorld(ctx, RpgMechanic.Trading, "rpg_trading_disabled",);
    if (!world.ok) { return world.result; }
    const target = await resolveTargetActor(ctx, params,);
    if (!target.ok) { return target.result; }

    const offers = await listOffers(ctx.db, world.worldId, target.actorId,);

    return {
      content: jsonStringifyOr({
        ok: true,
        actorId: target.actorId,
        worldId: world.worldId,
        offers,
      },),
    };
  },
};

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Loot claim / steal attempt RPG tools for autonomous LLM actors.
 *
 * Safety: both tools are world-mechanic gated, require tool context,
 * resolve world via chat, enforce chat participation, and act only as the
 * calling actor (ctx.actorId). No silent item transfer: every attempt returns
 * an explicit outcome.
 */
import { getLogger, } from "../../logger";
import type { ToolDefinition, ToolExecutionContext, ToolResult, } from "../../plugins/types";
import { rollDie, } from "../../rpg/dice";
import { checkMechanicEnabled, RpgMechanic, } from "../../rpg/service/world-gate";
import { transfer, } from "../../story/items/instances";
import { jsonStringifyOr, } from "../../utils";
import { resolveWorldId, } from "./create-wizard-utils";

const log = getLogger().child({ module: "rpg-loot-tools", },);

export const RPG_LOOT_CLAIM = "rpg_loot_claim";
export const RPG_STEAL_ATTEMPT = "rpg_steal_attempt";

function err(content: Record<string, unknown>,): ToolResult {
  return { content: jsonStringifyOr(content,), isError: true, };
}

function asTrimmedString(value: unknown,): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asPositiveInt(value: unknown,): number | null {
  return typeof value === "number" && Number.isInteger(value,) && value > 0 ? value : null;
}

async function resolveActor(ctx: ToolExecutionContext, actorId: string,): Promise<boolean> {
  const participant = await ctx.db
    .selectFrom("chat_participants",)
    .select("actor_id",)
    .where("chat_id", "=", ctx.chatId,)
    .where("actor_id", "=", actorId,)
    .executeTakeFirst();

  return Boolean(participant,);
}

async function resolveActingActor(
  ctx: ToolExecutionContext,
): Promise<{ ok: true; actorId: string } | { ok: false; result: ToolResult }> {
  const actorId = asTrimmedString(ctx.actorId,) ?? "";
  if (!actorId) { return { ok: false, result: err({ error: "tool context must provide actorId", },), }; }
  const present = await resolveActor(ctx, actorId,);
  if (!present) {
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
  if (!world.ok) { return { ok: false, result: err({ error: world.message, },), }; }
  const gate = await checkMechanicEnabled(ctx.db, world.worldId, mechanic,);
  if (!gate.allowed) {
    return {
      ok: false,
      result: err({ error: gate.reason ?? `RPG ${mechanic} is disabled for this world`, reason, },),
    };
  }

  return { ok: true, worldId: world.worldId, };
}

export const rpgLootClaimTool: ToolDefinition = {
  name: RPG_LOOT_CLAIM,
  description:
    "Claim an unowned world item (loot drop) into the acting actor's inventory. Mutating. Fails when RPG loot is disabled, item is missing/owned by another actor, or actor is not a chat participant.",
  parameters: {
    type: "object",
    properties: {
      worldItemId: { type: "string", description: "World item instance id to claim.", },
      quantity: { type: "integer", description: "Quantity to claim (default: 1).", },
    },
    required: ["worldItemId",],
    additionalProperties: false,
  },
  handler: async (params, ctx,): Promise<ToolResult> => {
    if (!ctx) { return err({ error: "rpg_loot_claim requires generation context", },); }
    const world = await resolveMechanicWorld(ctx, RpgMechanic.Loot, "rpg_loot_disabled",);
    if (!world.ok) { return world.result; }
    const actor = await resolveActingActor(ctx,);
    if (!actor.ok) { return actor.result; }

    const worldItemId = asTrimmedString(params.worldItemId,);
    const quantity = params.quantity == null ? 1 : asPositiveInt(params.quantity,);
    if (!worldItemId) { return err({ error: "worldItemId is required", },); }
    if (quantity == null) { return err({ error: "quantity must be a positive integer", },); }

    const row = await ctx.db
      .selectFrom("world_items",)
      .select(["id", "owner_actor_id", "world_id", "quantity",],)
      .where("id", "=", worldItemId,)
      .where("world_id", "=", world.worldId,)
      .executeTakeFirst();

    if (!row) { return err({ error: "world item not found in this world", },); }
    if (row.owner_actor_id && row.owner_actor_id !== actor.actorId) {
      return err({ error: "world item is owned by another actor; use steal attempt instead", reason: "item_owned", },);
    }

    if (row.owner_actor_id === actor.actorId) {
      return {
        content: jsonStringifyOr({
          ok: true,
          claimed: false,
          alreadyOwned: true,
          worldItemId,
          actorId: actor.actorId,
        },),
      };
    }

    const result = await transfer({ db: ctx.db, }, worldItemId, world.worldId, quantity, undefined, actor.actorId,);
    if (!result.success) { return err({ error: "loot claim failed", reason: "transfer_failed", },); }

    return {
      content: jsonStringifyOr({
        ok: true,
        claimed: true,
        worldItemId,
        actorId: actor.actorId,
        quantity: result.transferred,
      },),
    };
  },
};

export const rpgStealAttemptTool: ToolDefinition = {
  name: RPG_STEAL_ATTEMPT,
  description:
    "Attempt to steal a world item from another chat participant. Mutating and contested (d20 vs d20, ties favor defender). Fails closed when RPG theft is disabled. Never transfers silently: returns explicit success/failure and rolls.",
  parameters: {
    type: "object",
    properties: {
      worldItemId: { type: "string", description: "World item instance id to steal.", },
      quantity: { type: "integer", description: "Quantity to steal (default: 1).", },
    },
    required: ["worldItemId",],
    additionalProperties: false,
  },
  handler: async (params, ctx,): Promise<ToolResult> => {
    if (!ctx) { return err({ error: "rpg_steal_attempt requires generation context", },); }
    const world = await resolveMechanicWorld(ctx, RpgMechanic.Theft, "rpg_theft_disabled",);
    if (!world.ok) { return world.result; }
    const actor = await resolveActingActor(ctx,);
    if (!actor.ok) { return actor.result; }

    const worldItemId = asTrimmedString(params.worldItemId,);
    const quantity = params.quantity == null ? 1 : asPositiveInt(params.quantity,);
    if (!worldItemId) { return err({ error: "worldItemId is required", },); }
    if (quantity == null) { return err({ error: "quantity must be a positive integer", },); }

    const row = await ctx.db
      .selectFrom("world_items",)
      .select(["id", "owner_actor_id", "world_id", "quantity",],)
      .where("id", "=", worldItemId,)
      .where("world_id", "=", world.worldId,)
      .executeTakeFirst();

    if (!row) { return err({ error: "world item not found in this world", },); }
    if (!row.owner_actor_id) {
      return err({ error: "world item is unowned; use loot claim instead", reason: "item_unowned", },);
    }

    if (row.owner_actor_id === actor.actorId) {
      return {
        content: jsonStringifyOr({
          ok: true,
          stolen: false,
          alreadyOwned: true,
          worldItemId,
          actorId: actor.actorId,
        },),
      };
    }

    const victimPresent = await resolveActor(ctx, row.owner_actor_id,);
    if (!victimPresent) {
      return err({ error: "item owner is not a participant of this chat", reason: "victim_not_participant", },);
    }

    const attackerRoll = rollDie(20,);
    const defenderRoll = rollDie(20,);
    const success = attackerRoll > defenderRoll;
    log.info("rpg_steal_attempt", {
      worldId: world.worldId,
      actorId: actor.actorId,
      victimActorId: row.owner_actor_id,
      worldItemId,
      quantity,
      attackerRoll,
      defenderRoll,
      success,
    },);

    if (!success) {
      return {
        content: jsonStringifyOr({
          ok: true,
          stolen: false,
          contested: true,
          worldItemId,
          actorId: actor.actorId,
          victimActorId: row.owner_actor_id,
          attackerRoll,
          defenderRoll,
          reason: "steal_failed",
        },),
      };
    }

    const moved = await transfer({ db: ctx.db, }, worldItemId, world.worldId, quantity, undefined, actor.actorId,);
    if (!moved.success) {
      return err({
        error: "steal roll succeeded but transfer failed",
        reason: "transfer_failed",
        contested: true,
        attackerRoll,
        defenderRoll,
      },);
    }

    return {
      content: jsonStringifyOr({
        ok: true,
        stolen: true,
        contested: true,
        worldItemId,
        actorId: actor.actorId,
        victimActorId: row.owner_actor_id,
        quantity: moved.transferred,
        attackerRoll,
        defenderRoll,
      },),
    };
  },
};

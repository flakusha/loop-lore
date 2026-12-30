// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared machinery for place_item / give_item: world + approval resolution,
 * definition lookup and the mode-dependent apply path (direct instance via
 * the placement services in auto_approve worlds, PENDING item_placement_requests
 * row (075) in review_queue worlds — the 073 default).
 */
import { ItemGenerationApproval, ItemPlacementKind, } from "../../db/enums";
import type { ToolExecutionContext, ToolResult, } from "../../plugins/types";
import { UniqueItemAlreadyExistsError, } from "../../story/items";
import { giveToNpc, placeInLocation, } from "../../story/items/placement";
import {
  createPlacementRequest,
  resolveItemDefinition,
} from "../../story/items/placement-requests";
import type { ItemState, } from "../../story/items/types";
import { jsonStringifyOr, } from "../../utils";
import { resolveWorldId, } from "./create-wizard-utils";

/** A placement tool's resolved write context. */
export interface PlacementWorld {
  ok: true;
  db: ToolExecutionContext["db"];
  chatId: string;
  worldId: string;
  /** Per-world item_generation_approval mode; review_queue is the default. */
  approval: ItemGenerationApproval;
  callerRole: "assistant" | "user";
}

/** Instance-free view of the world context used for definition lookups. */
export type PlacementWorldView =
  | { ok: false; message: string }
  | { ok: true } & PlacementWorld;

/**
 * Resolve the chat's world and its item_generation_approval mode — the same
 * authorization point create_item uses.
 * @param ctx
 */
export async function resolvePlacementWorld(
  ctx: ToolExecutionContext,
): Promise<PlacementWorldView> {
  const world = await resolveWorldId(ctx.db, { chatId: ctx.chatId, actorId: ctx.actorId, },);
  if (!world.ok) { return world; }

  const chatId = ctx.chatId;
  const worldRow = await ctx.db
    .selectFrom("worlds",)
    .select("item_generation_approval",)
    .where("id", "=", world.worldId,)
    .executeTakeFirst();

  return {
    ok: true,
    db: ctx.db,
    chatId,
    worldId: world.worldId,
    approval: worldRow?.item_generation_approval ?? ItemGenerationApproval.ReviewQueue,
    callerRole: ctx.callerRole ?? "assistant",
  };
}

/**
 * Resolve a definition reference (id, then exact name) scoped to the world.
 * @param world
 * @param itemRef
 */
export function resolvePlacementDefinition(world: PlacementWorld & { ok: true }, itemRef: string,) {
  const state: ItemState = { db: world.db, };
  return resolveItemDefinition(state, world.worldId, itemRef,);
}

/** Definition row resolved for a placement tool. */
export interface PlacementDefinition {
  id: string;
  name: string;
  approved_at: string | null;
}

/** Resolved world+definition, or a tool error ready to return. */
export type ApprovedPlacementTarget =
  | { ok: false; result: ToolResult }
  | { ok: true; world: PlacementWorld; definition: PlacementDefinition };

/**
 * Resolve world + definition and refuse pending/unapproved definitions.
 * Shared tail for place_item / give_item after param validation.
 * @param ctx
 * @param itemRef - trimmed definition id or exact name
 * @param pendingVerb - action word used in the pending-review error
 */
export async function resolveApprovedPlacementTarget(
  ctx: ToolExecutionContext,
  itemRef: string,
  pendingVerb: "given" | "placed",
): Promise<ApprovedPlacementTarget> {
  const world = await resolvePlacementWorld(ctx,);
  if (!world.ok) {
    return { ok: false, result: { content: jsonStringifyOr({ error: world.message, },), isError: true, }, };
  }

  const definition = await resolvePlacementDefinition(world, itemRef,);
  if (!definition) {
    return {
      ok: false,
      result: {
        content: jsonStringifyOr({
          error: `unknown item "${itemRef}" in this world — reference a definition id or exact name`,
        },),
        isError: true,
      },
    };
  }

  if (definition.approved_at == null) {
    return {
      ok: false,
      result: {
        content: jsonStringifyOr({
          error:
            `this item definition is still pending review — the world owner must approve it before it can be ${pendingVerb}`,
          itemId: definition.id,
        },),
        isError: true,
      },
    };
  }

  return { ok: true, world, definition, };
}

/**
 * Positive-integer tool parameter; anything else falls back to 1.
 * @param params
 * @param key
 */
export function placementIntParam(params: Record<string, unknown>, key: string,): number {
  const raw = params[key];
  return typeof raw === "number" && Number.isInteger(raw,) && raw > 0 ? raw : 1;
}

/** Pending/direct request payload shared by both tools. */
export interface DirectPlacementInput {
  db: ToolExecutionContext["db"];
  chatId: string;
  callerRole: "assistant" | "user";
  approval: ItemGenerationApproval;
  request: {
    worldId: string;
    itemId: string;
    kind: ItemPlacementKind;
    locationId?: string;
    actorId?: string;
    quantity: number;
    hidden: boolean;
  };
  successPayload: Record<string, unknown>;
}

/**
 * Apply a placement according to the world's approval mode: review_queue
 * (the default) writes a PENDING request and creates NOTHING; auto_approve
 * creates the instance immediately through placeInLocation/giveToNpc so
 * max_stack/unique rules are inherited, never a raw world_items insert.
 * @param input
 * @returns the tool result describing what happened
 */
export async function approveDirectPlacement(
  input: DirectPlacementInput,
): Promise<{ content: string; isError?: boolean; metadata?: Record<string, unknown> }> {
  const state: ItemState = { db: input.db, };
  const { request, } = input;

  if (input.approval !== ItemGenerationApproval.AutoApprove) {
    const requestId = await createPlacementRequest(state, {
      worldId: request.worldId,
      itemId: request.itemId,
      kind: request.kind,
      locationId: request.locationId ?? null,
      actorId: request.actorId ?? null,
      quantity: request.quantity,
      hidden: request.hidden,
      chatId: input.chatId,
      requestedByRole: input.callerRole,
    },);

    return {
      content: jsonStringifyOr({
        ok: true,
        pending: true,
        requestId,
        itemId: request.itemId,
        quantity: request.quantity,
        ...input.successPayload,
        message:
          "Placement awaits the world owner's approval — no instance was created. It appears in the world's pending placement review queue.",
      },),
      metadata: { requestId, pending: true, },
    };
  }

  try {
    const instanceId = request.kind === ItemPlacementKind.Location
      ? await placeInLocation(
        state,
        request.itemId,
        request.locationId!,
        request.worldId,
        request.quantity,
        request.hidden,
      )
      : await giveToNpc(state, request.itemId, request.actorId!, request.worldId, request.quantity,);

    return {
      content: jsonStringifyOr({
        ok: true,
        instanceId,
        itemId: request.itemId,
        quantity: request.quantity,
        ...input.successPayload,
      },),
      metadata: { instanceId, },
    };
  } catch (error) {
    if (error instanceof UniqueItemAlreadyExistsError) {
      return {
        content: jsonStringifyOr({
          error: "a unique item instance of this definition already exists in the world",
          itemId: request.itemId,
        },),
        isError: true,
      };
    }

    throw error;
  }
}

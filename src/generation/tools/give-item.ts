// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * give_item — builtin assistant tool for giving an instance of an
 * ALREADY-EXISTING item definition to a chat participant.
 *
 * Create-only: the tool references a DEFINITION by id or exact name —
 * transferring an existing instance is not expressible. Approval behaviour
 * mirrors place_item / create_item: review_queue worlds get a PENDING
 * item_placement_requests row (075) instead of an instance; auto_approve
 * worlds create the carried instance immediately via `giveToNpc`.
 */
import { ItemPlacementKind, } from "../../db/enums";
import type { ToolDefinition, ToolResult, } from "../../plugins/types";
import { jsonStringifyOr, } from "../../utils";
import {
  approveDirectPlacement,
  placementIntParam,
  resolvePlacementDefinition,
  resolvePlacementWorld,
} from "./placement-shared";

/** Canonical tool name. */
export const GIVE_ITEM = "give_item";

/** JSON Schema parameters exposed to the model. */
const PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: {
    item: {
      type: "string",
      description:
        "Item DEFINITION id or exact name. References an existing definition, never an instance id — giving does not transfer existing instances.",
    },
    actor: {
      type: "string",
      description: "Actor id of a chat participant to give the item to.",
    },
    quantity: {
      type: "integer",
      minimum: 1,
      description: "How many to give; defaults to 1.",
    },
  },
  required: ["item", "actor",],
  additionalProperties: false,
};

/**
 * The builtin give-item tool definition. Registered at plugin load time
 * (core origin); executed with per-request context.
 * @returns {Promise<ToolResult>}
 */
export const giveItemTool: ToolDefinition = {
  name: GIVE_ITEM,
  description:
    "Give a new instance of an existing item definition (by id or exact name) to an actor participating in the chat. In worlds with item review enabled, the placement awaits the world owner's approval; nothing is created until then. This cannot transfer existing instances.",
  parameters: PARAMETERS,
  writeAuthority: "create-update",
  handler: async (params, ctx,): Promise<ToolResult> => {
    if (!ctx) {
      return { content: '{"error":"give_item requires generation context"}', isError: true, };
    }

    const item = params.item;
    if (typeof item !== "string" || item.trim().length === 0) {
      return { content: '{"error":"item is required and must be a definition id or exact name"}', isError: true, };
    }

    const actor = params.actor;
    if (typeof actor !== "string" || actor.trim().length === 0) {
      return { content: '{"error":"actor is required and must be a chat participant actor id"}', isError: true, };
    }

    const world = await resolvePlacementWorld(ctx,);
    if (!world.ok) {
      return { content: jsonStringifyOr({ error: world.message, },), isError: true, };
    }

    const definition = await resolvePlacementDefinition(world, item.trim(),);
    if (!definition) {
      return {
        content: jsonStringifyOr({
          error: `unknown item "${item.trim()}" in this world — reference a definition id or exact name`,
        },),
        isError: true,
      };
    }

    if (definition.approved_at == null) {
      return {
        content: jsonStringifyOr({
          error:
            "this item definition is still pending review — the world owner must approve it before it can be given",
          itemId: definition.id,
        },),
        isError: true,
      };
    }

    const participant = await world.db
      .selectFrom("chat_participants",)
      .select("actor_id",)
      .where("chat_id", "=", world.chatId,)
      .where("actor_id", "=", actor.trim(),)
      .executeTakeFirst();

    if (!participant) {
      return {
        content: jsonStringifyOr({ error: `actor "${actor.trim()}" is not a participant of this chat`, },),
        isError: true,
      };
    }

    const quantity = placementIntParam(params, "quantity",);

    return approveDirectPlacement({
      db: world.db,
      chatId: world.chatId,
      callerRole: world.callerRole,
      approval: world.approval,
      request: {
        worldId: world.worldId,
        itemId: definition.id,
        kind: ItemPlacementKind.Actor,
        actorId: actor.trim(),
        quantity,
        hidden: false,
      },
      successPayload: { actorId: actor.trim(), itemId: definition.id, name: definition.name, },
    },);
  },
};

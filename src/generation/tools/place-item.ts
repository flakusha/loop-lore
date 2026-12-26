// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * place_item — builtin assistant tool for placing an instance of an
 * ALREADY-EXISTING item definition at the chat's current location.
 *
 * Create-only: the tool references a DEFINITION by id or exact name — moving
 * an existing instance is not expressible. Behaviour follows the world's
 * `item_generation_approval` mode (073), read the same way create_item does:
 * - `review_queue` (the default): no instance is created; a PENDING
 *   `item_placement_requests` row (075) is written and the tool reports that
 *   the world owner's approval is awaited (review surface: story-items
 *   placement routes).
 * - `auto_approve`: the instance is created immediately through
 *   `placeInLocation`, inheriting max_stack/unique handling.
 *
 * A definition whose `approved_at` is NULL is refused either way (create
 * nothing): pending definitions are not live.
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
export const PLACE_ITEM = "place_item";

/** JSON Schema parameters exposed to the model. */
const PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: {
    item: {
      type: "string",
      description:
        "Item DEFINITION id or exact name. References an existing definition, never an instance id — placing does not move existing instances.",
    },
    quantity: {
      type: "integer",
      minimum: 1,
      description: "How many to place; defaults to 1.",
    },
    hidden: {
      type: "boolean",
      description: "Place the instance hidden; defaults to false.",
    },
  },
  required: ["item",],
  additionalProperties: false,
};

/**
 * The builtin item-placement tool definition. Registered at plugin load time
 * (core origin); executed with per-request context.
 * @returns {Promise<ToolResult>}
 */
export const placeItemTool: ToolDefinition = {
  name: PLACE_ITEM,
  description:
    "Place a new instance of an existing item definition (by id or exact name) at the chat's current location. In worlds with item review enabled, the placement awaits the world owner's approval; nothing is created until then. This cannot move existing instances.",
  parameters: PARAMETERS,
  writeAuthority: "create-update",
  handler: async (params, ctx,): Promise<ToolResult> => {
    if (!ctx) {
      return { content: '{"error":"place_item requires generation context"}', isError: true, };
    }

    const item = params.item;
    if (typeof item !== "string" || item.trim().length === 0) {
      return { content: '{"error":"item is required and must be a definition id or exact name"}', isError: true, };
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
            "this item definition is still pending review — the world owner must approve it before it can be placed",
          itemId: definition.id,
        },),
        isError: true,
      };
    }

    const quantity = placementIntParam(params, "quantity",);
    const hidden = params.hidden === true;

    // The chat's current location is the only model-independent destination
    // (same seam the game-state prompt section reads).
    const chat = await world.db
      .selectFrom("chats",)
      .select("current_location_id",)
      .where("id", "=", world.chatId,)
      .executeTakeFirst();

    const locationId = chat?.current_location_id ?? null;
    if (!locationId) {
      return {
        content: jsonStringifyOr({ error: "the chat has no current location to place the item at", },),
        isError: true,
      };
    }

    return approveDirectPlacement({
      db: world.db,
      chatId: world.chatId,
      callerRole: world.callerRole,
      approval: world.approval,
      request: {
        worldId: world.worldId,
        itemId: definition.id,
        kind: ItemPlacementKind.Location,
        locationId,
        quantity,
        hidden,
      },
      successPayload: { locationId, itemId: definition.id, name: definition.name, },
    },);
  },
};

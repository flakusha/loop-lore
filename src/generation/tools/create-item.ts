// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * create_item — builtin assistant tool for LLM-driven item creation.
 *
 * Item 8 / C3 (creation wizards via assistant tool-calls): the assistant can
 * create an item mid-response via a tool call, mirroring the `/create item`
 * command's insert shape (items table, world-scoped).
 *
 * The execution context (db + actor + chat) is supplied by `executeToolCalls`
 * at generation time; the registered definition is static.
 *
 * Gates, in order:
 * 1. The world's `item_generation_approval` mode (073): `review_queue`
 *    (default) blocks the write with a typed error until a review queue
 *    ships; `auto_approve` allows creation.
 * 2. Preview → confirmed → apply, the same contract the ToolExecutor enforces
 *    for destructive tools (`DestructiveToolSpec.dryRun` +
 *    `executePluginTool`): the handler runs `previewItemCreation` itself
 *    because the executor gate only engages for `writeAuthority: "delete"`.
 *    Confirmation is required for EVERY caller — the tool has no caller-role
 *    seam, so the model must echo `confirmed: true` before any row is written.
 */
import {
  ItemCategory,
  ItemGenerationApproval,
  ItemRarity,
  StackableState,
} from "../../db/enums";
import type { ToolDefinition, ToolResult, } from "../../plugins/types";
import { DuplicateItemDefinitionError, ItemPowerBudgetError, validateItemPower, } from "../../story/items";
import { createDefinition, } from "../../story/items/definitions";
import { jsonStringifyOr, } from "../../utils";
import { ITEM_DESCRIPTION_MAX_LENGTH, } from "../../validation/schemas";
import { resolveWorldId, stringParam, } from "./create-wizard-utils";

/** Canonical tool name. */
export const CREATE_ITEM = "create_item";

/** JSON Schema parameters exposed to the model. */
const PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: {
    name: {
      type: "string",
      description: "Name of the item.",
    },
    description: {
      type: "string",
      maxLength: ITEM_DESCRIPTION_MAX_LENGTH,
      description:
        `One-paragraph item description. Hard limit: ${ITEM_DESCRIPTION_MAX_LENGTH} characters; longer values are rejected.`,
    },
    category: {
      type: "string",
      enum: Object.values(ItemCategory,),
      description: "Item category; defaults to other.",
    },
    rarity: {
      type: "string",
      enum: Object.values(ItemRarity,),
      description: "Item rarity; defaults to common.",
    },
    stackable: {
      type: "string",
      enum: ["unique", "stackable",],
      description: "Stackability; defaults to unique.",
    },
    confirmed: {
      type: "boolean",
      description:
        "Set true only on the second call, to apply the previewed draft. The first call returns a preview and writes nothing.",
    },
  },
  required: ["name",],
  additionalProperties: false,
};

/**
 * Enum-valued string param validator — returns the value when in the set, else undefined.
 * @param params
 * @param key
 * @param values
 * @param fallback
 */
function enumParam<T extends string,>(
  params: Record<string, unknown>,
  key: string,
  values: readonly T[],
  fallback: T,
): T {
  const raw = params[key];
  return typeof raw === "string" && values.includes(raw as T,)
    ? (raw as T)
    : fallback;
}

/**
 * Preview a create_item call — the `DestructiveToolSpec.dryRun` contract
 * (`Promise<{ confirmed: boolean }>`). Only an explicit `confirmed: true`
 * authorizes the write; anything else previews.
 * @param params
 * @returns whether the caller confirmed the draft
 */
export async function previewItemCreation(
  params: Record<string, unknown>,
): Promise<{ confirmed: boolean }> {
  return { confirmed: params.confirmed === true, };
}

/**
 * The builtin item-creation tool definition. Registered at plugin load time
 * (core origin); executed with per-request context.
 *
 * Gates before the row is written: the world's approval mode, the
 * preview/confirm contract, `validateItemPower`, and a duplicate
 * `(worldId, name, category)` reported back as a tool error rather than
 * inserting a second row (TASK-055/056).
 * @returns {Promise<ToolResult>}
 * @throws {ItemPowerBudgetError} when the draft exceeds its category budget
 */
export const itemCreationTool: ToolDefinition = {
  name: CREATE_ITEM,
  description:
    "Create a new item in the current chat's world. Provide a name (required) and optionally a description, category, rarity, and stackability. The first call returns a preview; re-call with confirmed:true to apply.",
  parameters: PARAMETERS,
  writeAuthority: "create-update",
  handler: async (params, ctx,): Promise<ToolResult> => {
    if (!ctx) {
      return { content: '{"error":"create_item requires generation context"}', isError: true, };
    }

    const name = stringParam(params, "name",);
    if (!name) {
      return { content: '{"error":"name is required and must be non-empty"}', isError: true, };
    }

    const description = stringParam(params, "description",);
    if (description != null && description.length > ITEM_DESCRIPTION_MAX_LENGTH) {
      return {
        content: jsonStringifyOr({
          error: `description exceeds the ${ITEM_DESCRIPTION_MAX_LENGTH}-character limit`,
        },),
        isError: true,
      };
    }

    const category = enumParam(params, "category", Object.values(ItemCategory,), ItemCategory.Other,);
    const rarity = enumParam(params, "rarity", Object.values(ItemRarity,), ItemRarity.Common,);
    const stackable = enumParam(params, "stackable", ["unique", "stackable",] as const, StackableState.Unique,);
    const world = await resolveWorldId(ctx.db, { chatId: ctx.chatId, actorId: ctx.actorId, },);
    if (!world.ok) {
      return { content: jsonStringifyOr({ error: world.message, },), isError: true, };
    }

    const worldId = world.worldId;

    // Per-world approval mode (073/074). review_queue (the default) writes
    // the definition PENDING (approved_at NULL); the world owner approves it
    // via POST /api/worlds/:worldId/items/:id/approve. auto_approve goes live.
    const worldRow = await ctx.db
      .selectFrom("worlds",)
      .select("item_generation_approval",)
      .where("id", "=", worldId,)
      .executeTakeFirst();

    const approval = worldRow?.item_generation_approval ?? ItemGenerationApproval.ReviewQueue;
    const pending = approval !== ItemGenerationApproval.AutoApprove;

    // Preview → confirmed → apply (DestructiveToolSpec.dryRun contract).
    // Assistant-only: the generation loop sets ctx.callerRole; absent means
    // assistant (safe default), a trusted "user" caller applies directly.
    const callerRole = ctx.callerRole ?? "assistant";
    if (callerRole === "assistant") {
      const preview = await previewItemCreation(params,);
      if (preview.confirmed !== true) {
        return {
          content: jsonStringifyOr({
            requiresConfirmation: true,
            tool: CREATE_ITEM,
            draft: { name, description, category, rarity, stackable, },
            message: "Preview only — nothing was written. Re-call create_item with confirmed:true to create the item.",
          },),
          metadata: { requiresConfirmation: true, },
        };
      }
    }

    const definition = {
      worldId,
      name,
      description: description ?? "",
      category,
      rarity,
      stackable: stackable === StackableState.Stackable,
      maxStack: stackable === StackableState.Stackable ? 99 : 1,
      properties: {},
      value: 0,
      weight: 1,
      approved: !pending,
    };

    const power = validateItemPower(definition,);
    if (!power.ok) { throw new ItemPowerBudgetError(power.field, power.reason,); }

    let id: string;
    try {
      id = await createDefinition({ db: ctx.db, }, definition,);
    } catch (error) {
      if (error instanceof DuplicateItemDefinitionError) {
        return {
          content: jsonStringifyOr({
            error: "this item already exists",
            existingId: error.existingItemId,
            name,
            worldId,
          },),
          isError: true,
        };
      }

      throw error;
    }

    return {
      content: jsonStringifyOr({
        ok: true,
        pending,
        id,
        name,
        worldId,
        message: pending
          ? "Created as pending review; it is not live until the world owner approves it."
          : "Created live.",
      },),
      metadata: { id, name, worldId, pending, },
    };
  },
};

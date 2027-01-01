// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Planning tools — builtin assistant tools for plan-item CRUD via the
 * PlanningService.
 *
 * Every item is scoped to the generating user (resolved from the actor's
 * owning user) and the generating chat: list/advance never see or touch rows
 * outside that pair. The handler fails closed when there is no execution
 * context, no resolvable owner, or a param is invalid.
 */
import { PlanItemKind, PlanItemState, } from "../../db/enums-story/plans";
import { TransitionError, } from "../../db/state";
import { createPlanningService, type PlanItemRow, type PlanningService, } from "../../planning/service";
import type { ToolDefinition, ToolExecutionContext, ToolResult, } from "../../plugins/types";
import { asError, jsonStringifyOr, } from "../../utils";
import { resolveOwnerUserId, stringParam, } from "./create-wizard-utils";

/** Canonical tool name. */
export const PLAN_ADD = "plan_add";
/** Canonical tool name. */
export const PLAN_LIST = "plan_list";
/** Canonical tool name. */
export const PLAN_ADVANCE = "plan_advance";

const KIND_VALUES = Object.values(PlanItemKind,);
const STATE_VALUES = Object.values(PlanItemState,);

/** JSON Schema parameters exposed to the model. */
const ADD_PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: {
    title: {
      type: "string",
      description: "Short plan-item title.",
    },
    kind: {
      type: "string",
      enum: KIND_VALUES,
      description: "Plan-item kind; defaults to step.",
    },
    state: {
      type: "string",
      enum: STATE_VALUES,
      description: "Initial state after creation; defaults to todo.",
    },
    parentId: {
      type: "string",
      description: "Optional parent plan item id (same owner and chat).",
    },
    dueAt: {
      type: "string",
      description: "Optional ISO-8601 due instant.",
    },
    priority: {
      type: "number",
      description: "Optional numeric priority; defaults to 0.",
    },
  },
  required: ["title",],
  additionalProperties: false,
};

const LIST_PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

const ADVANCE_PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: {
    id: {
      type: "string",
      description: "Plan item id to advance.",
    },
    state: {
      type: "string",
      enum: STATE_VALUES,
      description: "Target state.",
    },
  },
  required: ["id", "state",],
  additionalProperties: false,
};

function enumParam<T extends string,>(
  params: Record<string, unknown>,
  key: string,
  values: readonly T[],
): T | undefined {
  const raw = params[key];
  return typeof raw === "string" && values.includes(raw as T,) ? (raw as T) : undefined;
}

interface Scope {
  ownerId: string;
  chatId: string;
  service: PlanningService;
}

type ScopeResult = { ok: true } & Scope | { ok: false; result: ToolResult };

/**
 * Resolve the owner-scoped planning service for a tool call, or an error result.
 * @param ctx - Tool execution context
 */
async function scopeFor(ctx: ToolExecutionContext,): Promise<ScopeResult> {
  const ownerId = await resolveOwnerUserId(ctx.db, ctx.actorId,);
  if (!ownerId) {
    return {
      ok: false,
      result: { content: jsonStringifyOr({ error: "generating actor has no owning user", },), isError: true, },
    };
  }

  return { ok: true, ownerId, chatId: ctx.chatId, service: createPlanningService(ctx.db,), };
}

/**
 * Whether a plan item belongs to the tool call's owner+chat scope.
 * @param item - Row to test
 * @param scope - Owner and chat scope
 */
function inScope(item: PlanItemRow | null, scope: { ownerId: string; chatId: string },): item is PlanItemRow {
  return !!item && item.owner_id === scope.ownerId && item.chat_id === scope.chatId;
}

/** Builtin plan_add tool definition. */
export const planAddTool: ToolDefinition = {
  name: PLAN_ADD,
  description:
    "Create a plan item in the current chat's plan. Provide a title (required) and optionally a kind, initial state, parentId, ISO dueAt, and priority. The item belongs to the current user and chat.",
  parameters: ADD_PARAMETERS,
  writeAuthority: "create-update",
  handler: async (params, ctx,): Promise<ToolResult> => {
    if (!ctx) {
      return { content: '{"error":"plan_add requires generation context"}', isError: true, };
    }

    const title = stringParam(params, "title",);
    if (!title) {
      return { content: '{"error":"title is required and must be non-empty"}', isError: true, };
    }

    const scope = await scopeFor(ctx,);
    if (!scope.ok) { return scope.result; }

    const kind = enumParam(params, "kind", KIND_VALUES,);
    const state = enumParam(params, "state", STATE_VALUES,);
    const parentId = stringParam(params, "parentId",);
    const dueAt = typeof params.dueAt === "string" ? params.dueAt : undefined;
    const priority = typeof params.priority === "number" && Number.isFinite(params.priority,)
      ? params.priority
      : undefined;

    try {
      if (parentId) {
        const parent = await scope.service.get(parentId,);
        if (!inScope(parent, scope,)) {
          return {
            content: jsonStringifyOr({ error: `parent plan item "${parentId}" not found in this chat`, },),
            isError: true,
          };
        }
      }

      let item = await scope.service.create({
        owner_id: scope.ownerId,
        chat_id: scope.chatId,
        title,
        ...(kind ? { kind, } : {}),
        ...(parentId ? { parent_id: parentId, } : {}),
        ...(dueAt !== undefined ? { due_at: dueAt, } : {}),
        ...(priority !== undefined ? { priority, } : {}),
      },);

      if (state && state !== item.state) {
        item = await scope.service.advance(item.id, state,) ?? item;
      }

      return { content: jsonStringifyOr({ ok: true, item, },), metadata: { itemId: item.id, }, };
    } catch (err) {
      return { content: jsonStringifyOr({ error: asError(err,).message, },), isError: true, };
    }
  },
};

/** Builtin plan_list tool definition. */
export const planListTool: ToolDefinition = {
  name: PLAN_LIST,
  description: "List the plan items for the current user in the current chat, ordered by position.",
  parameters: LIST_PARAMETERS,
  handler: async (_params, ctx,): Promise<ToolResult> => {
    if (!ctx) {
      return { content: '{"error":"plan_list requires generation context"}', isError: true, };
    }

    const scope = await scopeFor(ctx,);
    if (!scope.ok) { return scope.result; }

    const items = await scope.service.list(scope.ownerId, scope.chatId,);
    return { content: jsonStringifyOr({ ok: true, items, },), };
  },
};

/** Builtin plan_advance tool definition. */
export const planAdvanceTool: ToolDefinition = {
  name: PLAN_ADVANCE,
  description:
    "Advance a plan item owned by the current user in the current chat to a new state (todo, doing, done, blocked). Illegal transitions are refused.",
  parameters: ADVANCE_PARAMETERS,
  writeAuthority: "create-update",
  handler: async (params, ctx,): Promise<ToolResult> => {
    if (!ctx) {
      return { content: '{"error":"plan_advance requires generation context"}', isError: true, };
    }

    const id = stringParam(params, "id",);
    if (!id) {
      return { content: '{"error":"id is required and must be non-empty"}', isError: true, };
    }

    const state = enumParam(params, "state", STATE_VALUES,);
    if (!state) {
      return {
        content: jsonStringifyOr({ error: `state must be one of ${STATE_VALUES.join(", ",)}`, },),
        isError: true,
      };
    }

    const scope = await scopeFor(ctx,);
    if (!scope.ok) { return scope.result; }

    const existing = await scope.service.get(id,);
    if (!inScope(existing, scope,)) {
      return { content: jsonStringifyOr({ error: `plan item "${id}" not found`, },), isError: true, };
    }

    try {
      const item = await scope.service.advance(id, state,);
      if (!item) {
        return { content: jsonStringifyOr({ error: `plan item "${id}" not found`, },), isError: true, };
      }

      return { content: jsonStringifyOr({ ok: true, item, },), metadata: { itemId: id, }, };
    } catch (err) {
      const conflict = err instanceof TransitionError;
      return {
        content: jsonStringifyOr({ error: conflict ? asError(err,).message : "failed to advance plan item", },),
        isError: true,
      };
    }
  },
};

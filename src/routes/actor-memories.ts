// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Actor Memories Routes
 *
 * CRUD for memories stored per actor.
 */

import { Elysia, t, } from "elysia";
import { resolveSectionBudget, } from "../assistant/prompt/budgets";
import { recordAuditLog, } from "../memory/audit";
import { expandMemoryContext, } from "../memory/history-search";
import { can, } from "../users/permissions";
import { safeParseInt, } from "../utils/parse-number";
import { notFound, } from "../validation/middleware";
import { ErrorResponse, } from "../validation/schemas";
import { memoryCarryPlugin, } from "./actor-memories-carry";
import { actorMemoriesCitationsPlugin, } from "./actor-memories-citations";
import { createEntityRoutes, } from "./entity-routes";
import { checkOwnership, entityPaths, readEntityParams, } from "./entity-routes/context";
import { jsonResponse, } from "./http-utils";
import { type ConfigHandlerOpts, requestAuth, } from "./http-utils/handler-context";
import { memoryAuditRoutes, } from "./memory-audit";

/**
 * Budget context for the expand route: the route is actor-scoped, not
 * chat-scoped, so the world context-share ratio stays neutral (1).
 */
const BUDGET_CHAT = { id: "", mode: "story", world_id: null, current_location_id: null, };

/**
 * Read the id of a memory just created by the generic create route from its
 * 201 response body. The hook sees only the outgoing `Response`, so the
 * clone is parsed without consuming the body still sent to the caller.
 * @param response
 * @returns the created memory id, or undefined when the body is unreadable
 */
async function createdMemoryId(response: unknown,): Promise<string | undefined> {
  if (!(response instanceof Response)) { return undefined; }
  try {
    const body = await response.clone().json() as { id?: unknown };
    return typeof body.id === "string" ? body.id : undefined;
  } catch {
    // Observational only: an unreadable body skips the audit row, never the request.
    return undefined;
  }
}

/**
 * @param opts
 * @param opts.database
 * @param opts.config
 * @param prefix
 * @returns Elysia plugin for the actor memories CRUD surface.
 */
export function actorMemoriesRoutes(opts: ConfigHandlerOpts, prefix = "/api",): Elysia {
  const entityConfig = {
    parentPrefix: "actors",
    parentParam: "actorId",
    entityPath: "memories",
    entityName: "Memory",
    tableName: "actor_memories",
    parentFk: "actor_id",
    ownershipTable: "actors",
    ownershipFkColumn: "user_id",
    orderBy: [
      { column: "importance", dir: "desc", },
      { column: "created_at", dir: "desc", },
    ],
    filterField: { param: "type", column: "memory_type", },
    fieldMappings: {
      content: "content",
      confidence: "confidence",
      memoryType: "memory_type",
      importance: "importance",
      keywords: "keywords",
      pinned: "pinned",
      sourceChatId: "source_chat_id",
      sourceMessageIds: "source_message_ids",
      sourceChatIds: "source_chat_ids",
      extractionKind: "extraction_kind",
      expiresAt: "expires_at",
      scope: "scope",
      reviewStatus: "review_status",
    },
    jsonFields: ["keywords", "sourceMessageIds", "sourceChatIds",],
    defaults: {
      memoryType: "fact",
      confidence: 1,
      importance: 1,
      pinned: "unpinned",
    },
    createRequired: ["content",],
    writeGuard: async (
      guard: { body: Record<string, unknown>; existing: Record<string, unknown> | null; userRole: string | null },
    ) => {
      const bodyScope = guard.body.scope;
      const rowScope = (guard.existing as { scope?: string } | null)?.scope;
      const userRole = guard.userRole;
      if ((bodyScope === "world" || rowScope === "world") && !can(userRole, "admin.world",)) {
        return { ok: false as const, status: 403, message: "World memories are admin-managed", };
      }

      return { ok: true as const, };
    },
    valueTransforms: {
      pinned: (value: unknown,) => (value === true || value === "pinned" ? "pinned" : "unpinned"),
    },
    responseTransforms: {
      pinned: (value: unknown,) => value === "pinned",
    },
    markdown: (row: Record<string, unknown>,) =>
      "## " + String(row["memory_type"] ?? "memory",) + "\n\n" + String(row["content"] ?? "",),
  } as const;

  const { withIdPath, basePath, parentParam, } = entityPaths(entityConfig as never, prefix,);

  const expandRoute = new Elysia({ name: "memories-expand", },)
    .get(`${withIdPath}/expand`, async (ctx,) => {
      const params = readEntityParams(ctx.params,);
      const parentId = params[parentParam];
      const entityId = params.entityId;
      const { userId, userRole, } = requestAuth(ctx,);
      if (!parentId || !entityId) { return notFound("Memory not found",); }

      const ownershipOk = await checkOwnership(opts.database, entityConfig as never, parentId, userId, userRole,);
      if (!ownershipOk) { return notFound("Memory not found",); }

      const row = await opts.database
        .selectFrom("actor_memories",)
        .select("id",)
        .where("id", "=", entityId,)
        .where("actor_id", "=", parentId,)
        .executeTakeFirst();

      if (!row) { return notFound("Memory not found",); }

      const searchParams = new URL(ctx.request.url,).searchParams;
      const requested = searchParams.get("maxTokens",);
      const parsed = requested === null ? undefined : safeParseInt(requested,);
      // An explicit ?maxTokens=N wins; otherwise the budget comes from the
      // prompt config (system_config override, then config) - never a hardcoded cap.
      const maxTokens = parsed?.ok === true
        ? parsed.value
        : await resolveSectionBudget(
          { db: opts.database, chat: BUDGET_CHAT, config: opts.config, },
          "memory",
        );

      const expanded = await expandMemoryContext(opts.database, entityId, { maxTokens, },);
      if (!expanded) { return notFound("Memory not found",); }
      return jsonResponse(expanded,);
    }, {
      response: {
        200: t.Object({
          summary: t.String(),
          messages: t.Array(t.Object({
            id: t.String(),
            chatId: t.String(),
            role: t.String(),
            content: t.String(),
            createdAt: t.String(),
          },),),
          truncated: t.Boolean(),
        },),
        // No 401: the route has no auth guard — an anonymous caller fails
        // checkOwnership (null userId never matches) and gets the 404 below.
        404: ErrorResponse,
      },
      detail: {
        summary: "Expand Memory source chain",
        description: "Reconstruct the source message chain bound to a Memory (try-hard remember).",
        tags: ["Memory",],
      },
    },);

  // FEAT-075: emit audit rows for memory CRUD performed via the generic
  // entity-routes layer. We scope this hook to /api/actors/:actorId/memories
  // paths only — no other entity mounted under actor-memories.ts — so a
  // PUT/DELETE/POST on a memory URL writes one audit row.
  const auditHook = new Elysia({ name: "memory-audit-hook", },)
    .onAfterHandle(async (ctx,) => {
      const path = ctx.path;
      const method = ctx.request.method.toUpperCase();
      if (!path.startsWith(`${prefix}/actors/`,)) { return; }
      if (!path.includes("/memories",)) { return; }
      // Skip the audit-list sub-route itself (read-only; never audited).
      if (path.endsWith("/audit",)) { return; }
      // Citation feedback records its own single `modify` audit row.
      if (path.endsWith("/citation-feedback",)) { return; }

      const params = ctx.params as Record<string, string | undefined>;
      const actorId = params.actorId;
      let memoryId = params.entityId;
      const { userId, } = requestAuth(ctx,);
      // Skip writes that did not actually mutate state (4xx handler returned
      // early). Handlers return raw `Response` objects, and `ctx.set.status`
      // stays 200 for those — the only truthful status lives on the returned
      // response itself (see the idempotency hook in elysia-app.ts).
      const setStatus = (ctx.set as { status?: number | string } | undefined)?.status;
      const response = (ctx as { response?: unknown }).response;
      const status = response instanceof Response
        ? response.status
        : typeof setStatus === "number"
        ? setStatus
        : 200;

      if (status >= 400) { return; }
      if (!actorId) { return; }

      let action: "create" | "pin" | "unpin" | "modify" | "delete" | null = null;
      if (method === "DELETE") { action = "delete"; }
      else if (method === "PUT") {
        const body = (ctx as { body?: Record<string, unknown> }).body ?? {};
        if (body.pinned === true || body.pinned === "pinned") { action = "pin"; }
        else if (body.pinned === false || body.pinned === "unpinned") { action = "unpin"; }
        else { action = "modify"; }
      } else if (method === "POST" && !memoryId && path.endsWith("/memories",)) {
        // Create: the new memory's id exists only in the 201 response body.
        memoryId = await createdMemoryId(response,);
        action = "create";
      }

      if (!action || !memoryId) { return; }

      await recordAuditLog(opts.database, [{
        memoryId,
        actorId,
        userId,
        action,
        details: { method, path, },
      },],);
    },);

  return auditHook
    .use(memoryAuditRoutes({ database: opts.database, }, prefix,),)
    .use(expandRoute,)
    .use(actorMemoriesCitationsPlugin({ database: opts.database, }, prefix,),)
    .use(
      memoryCarryPlugin({ database: opts.database, }, {
        entityConfig: entityConfig as never,
        withIdPath,
        basePath,
      },),
    )
    .use(createEntityRoutes(entityConfig as never, opts, prefix,),);
}

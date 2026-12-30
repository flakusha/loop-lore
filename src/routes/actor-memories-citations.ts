// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Actor-memory citation routes:
 *   GET  /actors/:actorId/memories/citations?chatId=...
 *   POST /actors/:actorId/memories/:entityId/citation-feedback
 */
import { Elysia, t, } from "elysia";
import { checkChatAccess, } from "../chat/service/access";
import type { Db, } from "../db";
import { recordAuditLog, } from "../memory/audit";
import { loadMemoryCitations, } from "../memory/injection/history";
import { parseShareability, } from "../memory/shareability";
import { can, } from "../users/permissions";
import { jsonStringifyOr, } from "../utils";
import { safeParseInt, } from "../utils/parse-number";
import { ErrorResponse, } from "../validation/schemas";
import { checkOwnership, entityPaths, readEntityParams, } from "./entity-routes/context";
import type { EntityConfig, } from "./entity-routes/types";
import { jsonError, jsonResponse, requireAuth, } from "./http-utils";

const OWNERSHIP_CONFIG: EntityConfig = {
  parentPrefix: "actors",
  parentParam: "actorId",
  entityPath: "memories",
  entityName: "Memory",
  tableName: "actor_memories",
  parentFk: "actor_id",
  ownershipTable: "actors",
  ownershipFkColumn: "user_id",
  orderBy: [],
  fieldMappings: {},
  jsonFields: [],
  defaults: {},
  createRequired: [],
};

const CLOSED = { additionalProperties: false, };

interface CitationsQuery {
  chatId: string;
  turnNumber?: string;
  limit?: string;
}

interface CitationShareabilityBody {
  shareProbability?: number;
  trustedActorIds?: string[];
  blockedActorIds?: string[];
}

interface CitationFeedbackBody {
  deprioritize?: boolean;
  shareability?: CitationShareabilityBody;
}

const citationKindSchema = t.Union([t.Literal("semantic",), t.Literal("keyphrase",), t.Literal("injected",),],);

/**
 * @param opts
 * @param opts.database
 * @param prefix
 * @returns Elysia plugin serving actor-memory citation reads and feedback writes.
 */
export function actorMemoriesCitationsPlugin(opts: { database: Db }, prefix = "/api",): Elysia {
  const { basePath, withIdPath, } = entityPaths(OWNERSHIP_CONFIG, prefix,);

  return new Elysia({ name: "memory-citations", },)
    .get(`${basePath}/citations`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const params = readEntityParams(ctx.params,);
      const actorId = params.actorId;
      if (!actorId) { return jsonError("Memory not found", 404,); }

      const owned = await checkOwnership(opts.database, OWNERSHIP_CONFIG, actorId, auth.userId, auth.userRole,);
      if (!owned) { return jsonError("Memory not found", 404,); }

      const query = ctx.query as CitationsQuery;
      if (query.chatId.trim() === "") { return jsonError("chatId is required", 400,); }
      const turnParsed = query.turnNumber === undefined ? null : safeParseInt(query.turnNumber,);
      const limitParsed = query.limit === undefined ? null : safeParseInt(query.limit,);
      if (
        (turnParsed !== null && (!turnParsed.ok || turnParsed.value < 1)) ||
        (limitParsed !== null && (!limitParsed.ok || limitParsed.value < 1 || limitParsed.value > 200))
      ) {
        return jsonError("Invalid citation query parameters", 400,);
      }

      const turnNumber = turnParsed !== null && turnParsed.ok ? turnParsed.value : undefined;
      const limit = limitParsed !== null && limitParsed.ok ? limitParsed.value : undefined;

      const access = await checkChatAccess(opts.database, query.chatId, auth.userId, auth.userRole,);
      if (!access.ok) { return jsonError("Chat not found", 404,); }

      const citations = await loadMemoryCitations(opts.database, actorId, query.chatId, {
        turnNumber,
        limit,
      },);

      return jsonResponse({ citations, },);
    }, {
      query: t.Object({
        chatId: t.String({ minLength: 1, },),
        turnNumber: t.Optional(t.String({ pattern: "^[1-9][0-9]*$", },),),
        limit: t.Optional(t.String({ pattern: "^[1-9][0-9]*$", },),),
      },),
      response: {
        200: t.Object({
          citations: t.Array(t.Object({
            memoryId: t.String(),
            kind: citationKindSchema,
            reason: t.String(),
            sourceRef: t.Union([t.String(), t.Null(),],),
          },),),
        },),
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "List actor memory citations",
        description: "Chat-scoped citation history derived from memory inject audit rows.",
        tags: ["Memory",],
      },
    },)
    .post(`${withIdPath}/citation-feedback`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const params = readEntityParams(ctx.params,);
      const actorId = params.actorId;
      const entityId = params.entityId;
      if (!actorId || !entityId) { return jsonError("Memory not found", 404,); }

      const owned = await checkOwnership(opts.database, OWNERSHIP_CONFIG, actorId, auth.userId, auth.userRole,);
      if (!owned) { return jsonError("Memory not found", 404,); }

      const row = await opts.database
        .selectFrom("actor_memories",)
        .select(["id", "scope", "importance", "shareability",],)
        .where("id", "=", entityId,)
        .where("actor_id", "=", actorId,)
        .executeTakeFirst();

      if (!row) { return jsonError("Memory not found", 404,); }
      if (row.scope === "world" && !can(auth.userRole, "admin.world",)) {
        return jsonError("World memories are admin-managed", 403,);
      }

      const body = (ctx.body ?? {}) as CitationFeedbackBody;
      const share = body.shareability;
      if (body.deprioritize !== true && share === undefined) {
        return jsonError("deprioritize or shareability is required", 400,);
      }

      const importanceBefore = row.importance;
      const nextImportance = body.deprioritize === true
        ? Math.max(0, Math.trunc(importanceBefore,) - 1,)
        : importanceBefore;

      const importanceChanged = nextImportance !== importanceBefore;

      let nextShareability = row.shareability;
      let shareabilityChanged = false;
      if (share !== undefined) {
        if (
          share.shareProbability !== undefined &&
          (typeof share.shareProbability !== "number" || !Number.isFinite(share.shareProbability,) ||
            share.shareProbability < 0 || share.shareProbability > 1)
        ) {
          return jsonError("shareProbability must be between 0 and 1", 400,);
        }

        const current = parseShareability(row.shareability,);
        const merged = {
          shareProbability: share.shareProbability ?? current.shareProbability,
          trustedActorIds: share.trustedActorIds ?? current.trustedActorIds,
          blockedActorIds: share.blockedActorIds ?? current.blockedActorIds,
        };

        const mergedJson = jsonStringifyOr(merged,);
        if (mergedJson !== jsonStringifyOr(current,)) {
          nextShareability = mergedJson;
          shareabilityChanged = true;
        }
      }

      if (importanceChanged || shareabilityChanged) {
        await opts.database
          .updateTable("actor_memories",)
          .set({
            ...(importanceChanged ? { importance: nextImportance, } : {}),
            ...(shareabilityChanged ? { shareability: nextShareability, } : {}),
            updated_at: new Date().toISOString(),
          },)
          .where("id", "=", entityId,)
          .where("actor_id", "=", actorId,)
          .execute();

        await recordAuditLog(opts.database, [{
          memoryId: entityId,
          actorId,
          userId: auth.userId,
          action: "modify",
          details: {
            method: "POST",
            path: ctx.path,
            reason: "citation_feedback",
            deprioritized: importanceChanged,
            importanceBefore,
            importanceAfter: importanceChanged ? nextImportance : importanceBefore,
            shareabilityChanged,
          },
        },],);
      }

      return jsonResponse({
        memoryId: entityId,
        importance: importanceChanged ? nextImportance : importanceBefore,
        shareability: nextShareability,
      },);
    }, {
      body: t.Optional(t.Object({
        deprioritize: t.Optional(t.Boolean(),),
        shareability: t.Optional(t.Object({
          shareProbability: t.Optional(t.Number({ minimum: 0, maximum: 1, },),),
          trustedActorIds: t.Optional(t.Array(t.String({ minLength: 1, maxLength: 36, },), { maxItems: 100, },),),
          blockedActorIds: t.Optional(t.Array(t.String({ minLength: 1, maxLength: 36, },), { maxItems: 100, },),),
        }, CLOSED,),),
      }, CLOSED,),),
      response: {
        200: t.Object({
          memoryId: t.String(),
          importance: t.Integer(),
          shareability: t.Union([t.String(), t.Null(),],),
        },),
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Record memory citation feedback",
        description: "Lower a cited memory's importance or merge its shareability configuration.",
        tags: ["Memory",],
      },
    },);
}

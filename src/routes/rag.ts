// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 331

/**
 * World-scoped RAG HTTP surface: upload/ingest, document read, and retrieval.
 *
 * Uploads require world mutation access (`requireWorldOwner`) or, with a
 * `chatId`, chat access (the world is derived from the chat row); reads and
 * retrieval require world access (`requireWorldAccess`). Uploads default to
 * lexical-only ingestion unless an embed hook is configured on the route.
 */
import { randomUUID, } from "node:crypto";
import { checkChatAccess, } from "../chat/service";
import { createRateLimiter, type RateLimiter, rateLimitHeaders, } from "../middleware/rate-limit";
import { createRagService, } from "../rag";
import type { EmbedFn, IngestResult, RagScope, } from "../rag/ingest/types";
import { safeJsonParse, } from "../utils";
import {
  ErrorCode,
  HttpStatus,
  jsonError,
  jsonResponse,
  notFoundResponse,
  requireUserId,
  jsonNoContent,
  routeSpec,
} from "./http-utils";
import { type HandlerOpts, requestAuth, } from "./http-utils/handler-context";
import { requireWorldAccess, requireWorldOwner, } from "./worlds/access";

import { Elysia, t, } from "elysia";
import { ErrorResponse, } from "../validation/schemas";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 331
/**
 * World-scoped RAG HTTP surface: upload/ingest, document read, and retrieval.
 *
 * Uploads require world mutation access (`requireWorldOwner`) or, with a
 * `chatId`, chat access (the world is derived from the chat row); reads and
 * retrieval require world access (`requireWorldAccess`). Uploads default to
 * lexical-only ingestion unless an embed hook is configured on the route.
 */

/** Maximum uploaded document size in bytes. */
const MAX_RAG_UPLOAD_BYTES = 1024 * 1024;
const DEFAULT_ROUTE_TOP_K = 8;
const MAX_ROUTE_TOP_K = 20;

/** Route options: database plus an optional embed hook for semantic uploads. */
export interface RagRouteOpts extends HandlerOpts {
  embed?: EmbedFn;
  /** Per-user upload limiter; defaults to the module singleton below. */
  uploadLimiter?: RateLimiter;
}

// ponytail: 10 uploads/min/user constant; move to the F4 `rag` config section when it lands.
const defaultUploadLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 10, },);

interface ParsedUpload {
  worldId?: string;
  chatId?: string;
  text: string;
  sourceKey: string;
  title?: string;
  sourceUri?: string;
  mimeType: string;
  meta?: Record<string, unknown>;
}

function stringField(value: unknown,): string | undefined {
  if (typeof value !== "string") { return undefined; }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function tooLargeResponse(): Response {
  return jsonError({
    message: "Document exceeds maximum size",
    status: HttpStatus.UnprocessableEntity,
    code: ErrorCode.ValidationError,
  },);
}

async function parseRagUpload(request: Request,): Promise<ParsedUpload | Response> {
  const contentType = (request.headers.get("content-type",) ?? "").toLowerCase();

  if (contentType.includes("application/json",)) {
    const raw = await request.text();
    if (new TextEncoder().encode(raw,).length > MAX_RAG_UPLOAD_BYTES) { return tooLargeResponse(); }
    const parsed = safeJsonParse<unknown>(raw,);
    if (!parsed.ok) {
      return jsonError({ message: "Invalid JSON body", status: HttpStatus.BadRequest, code: ErrorCode.BadRequest, },);
    }

    const payload = parsed.value;
    if (payload === null || typeof payload !== "object" || Array.isArray(payload,)) {
      return jsonError({
        message: "JSON body must be an object",
        status: HttpStatus.BadRequest,
        code: ErrorCode.BadRequest,
      },);
    }

    const obj = payload as Record<string, unknown>;
    const worldId = stringField(obj.worldId,);
    const chatId = stringField(obj.chatId,);
    if (!worldId && !chatId) {
      return jsonError({ message: "worldId is required", status: HttpStatus.BadRequest, code: ErrorCode.BadRequest, },);
    }

    const text = typeof obj.text === "string" ? obj.text : "";
    if (!text.trim()) {
      return jsonError({ message: "text is required", status: HttpStatus.BadRequest, code: ErrorCode.BadRequest, },);
    }

    if (text.includes("\0",)) {
      return jsonError({
        message: "Document must be UTF-8 text",
        status: HttpStatus.BadRequest,
        code: ErrorCode.BadRequest,
      },);
    }

    const title = stringField(obj.title,);
    const sourceUri = stringField(obj.sourceUri,);
    const meta = obj.meta !== null && typeof obj.meta === "object" && !Array.isArray(obj.meta,)
      ? obj.meta as Record<string, unknown>
      : undefined;

    return {
      ...(worldId !== undefined ? { worldId, } : {}),
      ...(chatId !== undefined ? { chatId, } : {}),
      text,
      sourceKey: stringField(obj.sourceId,) ?? randomUUID(),
      mimeType: stringField(obj.mimeType,) ?? "text/plain",
      ...(title !== undefined ? { title, } : {}),
      ...(sourceUri !== undefined ? { sourceUri, } : {}),
      ...(meta !== undefined ? { meta, } : {}),
    };
  }

  if (contentType.includes("multipart/form-data",)) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return jsonError({
        message: "Invalid multipart body",
        status: HttpStatus.BadRequest,
        code: ErrorCode.BadRequest,
      },);
    }

    const worldId = stringField(form.get("worldId",),);
    const chatId = stringField(form.get("chatId",),);
    if (!worldId && !chatId) {
      return jsonError({ message: "worldId is required", status: HttpStatus.BadRequest, code: ErrorCode.BadRequest, },);
    }

    const fileValue = form.get("file",);
    const file = fileValue instanceof File ? fileValue : null;
    if (file && file.size > MAX_RAG_UPLOAD_BYTES) { return tooLargeResponse(); }
    const formText = file ? undefined : stringField(form.get("text",),);
    if (!file && !formText) {
      return jsonError({
        message: "file or text is required",
        status: HttpStatus.BadRequest,
        code: ErrorCode.BadRequest,
      },);
    }

    const text = file ? await file.text() : formText!;
    if (!text.trim()) {
      return jsonError({ message: "text is required", status: HttpStatus.BadRequest, code: ErrorCode.BadRequest, },);
    }

    if (text.includes("\0",)) {
      return jsonError({
        message: "Document must be UTF-8 text",
        status: HttpStatus.BadRequest,
        code: ErrorCode.BadRequest,
      },);
    }

    if (new TextEncoder().encode(text,).length > MAX_RAG_UPLOAD_BYTES) { return tooLargeResponse(); }
    const title = stringField(form.get("title",),) ?? (file?.name || undefined);
    const sourceUri = stringField(form.get("sourceUri",),);
    return {
      ...(worldId !== undefined ? { worldId, } : {}),
      ...(chatId !== undefined ? { chatId, } : {}),
      text,
      sourceKey: stringField(form.get("sourceId",),) ?? file?.name ?? randomUUID(),
      mimeType: file?.type || "text/plain",
      ...(title !== undefined ? { title, } : {}),
      ...(sourceUri !== undefined ? { sourceUri, } : {}),
    };
  }

  return jsonError({
    message: "Content-Type must be application/json or multipart/form-data",
    status: HttpStatus.BadRequest,
    code: ErrorCode.BadRequest,
  },);
}

/**
 * Build the world-scoped RAG HTTP routes.
 * @param opts - database and optional embed hook
 * @param prefix - route prefix (default `/api`)
 * @returns Elysia plugin with upload/read/retrieve endpoints
 */
export function ragRoutes(opts: RagRouteOpts, prefix = "/api",) {
  const { database, embed, } = opts;
  const uploadLimiter = opts.uploadLimiter ?? defaultUploadLimiter;
  const service = createRagService({
    db: database,
    ...(embed !== undefined ? { embed, } : {}),
  },);

  // Shared scope gate for the lifecycle routes (F3): manage rights are
  // the uploader (meta.uploadedBy server-stamped at upload, or the stamped
  // scope_user_id), the world owner/admin (requireWorldOwner), or — for
  // user-scoped docs — the document owner. Director-directed hardening
  // (2026-12-20 residuals): chat-scoped docs are NOT deletable by any chat
  // participant; read sharing (R2-1) is unchanged. Every deny is the same
  // 404 envelope as a missing document.
  const authorizeDocumentManage = async (
    documentId: string,
    userId: string,
    userRole: string | null,
  ): Promise<Response | { id: string }> => {
    const row = await database
      .selectFrom("rag_documents",)
      .select(["id", "scope_world_id", "scope_chat_id", "scope_user_id", "meta_json",],)
      .where("id", "=", documentId,)
      .executeTakeFirst();

    if (!row) { return notFoundResponse("Document not found",); }

    const metaParsed = safeJsonParse<unknown>(row.meta_json,);
    const meta = metaParsed.ok ? metaParsed.value : null;
    const uploader = meta !== null && typeof meta === "object" && !Array.isArray(meta,)
      ? (meta as Record<string, unknown>).uploadedBy
      : undefined;

    const isUploader = uploader === userId || row.scope_user_id === userId;

    if (isUploader) { return { id: row.id, }; }

    let worldId = row.scope_world_id;
    if (!worldId && row.scope_chat_id) {
      const chat = await database
        .selectFrom("chats",)
        .select("world_id",)
        .where("id", "=", row.scope_chat_id,)
        .executeTakeFirst();

      worldId = chat?.world_id ?? null;
    }

    if (worldId) {
      const denied = await requireWorldOwner(database, worldId, userId, userRole,);
      if (!denied) { return { id: row.id, }; }
    }

    return notFoundResponse("Document not found",);
  };

  return new Elysia({ name: "rag", },)
    .post(`${prefix}/rag/documents`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (userId instanceof Response) { return userId; }

      const limit = uploadLimiter.consume(userId,);
      if (!limit.allowed) {
        const base = jsonError({
          message: "Too many uploads",
          status: HttpStatus.TooManyRequests,
          code: ErrorCode.TooManyRequests,
        },);
        const headers = new Headers(base.headers,);
        for (const [name, value,] of Object.entries(rateLimitHeaders(limit, limit.resetSec,),)) {
          headers.set(name, value,);
        }
        return new Response(base.body, { status: base.status, headers, },);
      }

      const parsed = await parseRagUpload(ctx.request,);
      if (parsed instanceof Response) { return parsed; }

      const { userRole, } = requestAuth(ctx,);

      // Chat scope wins when both are sent: the chat row supplies the world
      // and chat access is the sharing boundary retrieval filters on.
      let scope: RagScope;
      let sourceId: string;
      if (parsed.chatId !== undefined) {
        const access = await checkChatAccess(database, parsed.chatId, userId, userRole,);
        if (!access.ok) {
          return jsonError({ message: "Chat not found", status: HttpStatus.NotFound, },);
        }

        const chat = await database
          .selectFrom("chats",)
          .select("world_id",)
          .where("id", "=", parsed.chatId,)
          .executeTakeFirst();

        const derivedWorldId = chat?.world_id ?? undefined;
        scope = {
          userId,
          chatId: parsed.chatId,
          ...(derivedWorldId !== undefined ? { worldId: derivedWorldId, } : {}),
        };

        sourceId = `${parsed.chatId}:${parsed.sourceKey}`;
      } else {
        // The parser guarantees worldId when chatId is absent.
        const worldId = parsed.worldId!;
        const denied = await requireWorldOwner(database, worldId, userId, userRole,);
        if (denied) { return denied; }
        scope = { worldId, };
        sourceId = `${worldId}:${parsed.sourceKey}`;
      }

      let result: IngestResult;
      try {
        result = await service.ingest({
          sourceKind: "manual",
          sourceId,
          text: parsed.text,
          mimeType: parsed.mimeType,
          scope,
          // Server-stamped uploadedBy must win over client meta: the
          // delete/reindex gate trusts it as the uploader identity.
          meta: { ...(parsed.meta ?? {}), uploadedBy: userId, },
          ...(parsed.title !== undefined ? { title: parsed.title, } : {}),
          ...(parsed.sourceUri !== undefined ? { sourceUri: parsed.sourceUri, } : {}),
        }, { embeddings: embed !== undefined, },);
      } catch {
        return jsonError({
          message: "RAG ingest failed",
          status: HttpStatus.InternalServerError,
          code: ErrorCode.ServerError,
        },);
      }

      if (result.status === "failed") {
        const embedding = result.reason?.startsWith("embedding_failed",) ?? false;
        const oversize = result.reason?.startsWith("chunk_budget_exceeded",) ?? false;
        return jsonError({
          message: result.reason ?? "RAG ingest failed",
          status: embedding
            ? HttpStatus.BadGateway
            : oversize
            ? HttpStatus.UnprocessableEntity
            : HttpStatus.BadRequest,
          code: embedding
            ? ErrorCode.BadGateway
            : oversize
            ? ErrorCode.ValidationError
            : ErrorCode.BadRequest,
        },);
      }

      return jsonResponse({
        documentId: result.documentId,
        status: result.status,
        chunks: result.chunks,
        embeddingIds: result.embeddingIds,
      }, result.status === "ingested" ? HttpStatus.Created : HttpStatus.OK,);
    }, { parse: "none", },)
    .get(`${prefix}/rag/documents/:id`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (userId instanceof Response) { return userId; }

      const row = await database
        .selectFrom("rag_documents",)
        .select([
          "id",
          "source_kind",
          "source_id",
          "source_uri",
          "title",
          "mime_type",
          "byte_size",
          "scope_world_id",
          "scope_chat_id",
          "status",
          "chunk_count",
          "token_count",
          "updated_at",
        ],)
        .where("id", "=", ctx.params.id,)
        .executeTakeFirst();

      if (!row || row.status !== "ready") {
        return notFoundResponse("Document not found",);
      }

      const { userRole, } = requestAuth(ctx,);
      if (row.scope_chat_id) {
        // Chat scope is the sharing boundary (R2-1): world access alone must
        // not expose another chat document by id.
        const access = await checkChatAccess(database, row.scope_chat_id, userId, userRole,);
        if (!access.ok) { return notFoundResponse("Document not found",); }
      } else if (row.scope_world_id) {
        const denied = await requireWorldAccess(database, row.scope_world_id, userId, userRole,);
        if (denied) { return denied; }
      } else {
        return notFoundResponse("Document not found",);
      }

      const chunks = await database
        .selectFrom("rag_chunks",)
        .select(["id", "chunk_index", "content", "token_estimate", "start_offset", "end_offset",],)
        .where("document_id", "=", row.id,)
        .orderBy("chunk_index", "asc",)
        .execute();

      return jsonResponse({
        document: {
          id: row.id,
          sourceKind: row.source_kind,
          sourceId: row.source_id,
          sourceUri: row.source_uri,
          mimeType: row.mime_type,
          byteSize: row.byte_size,
          worldId: row.scope_world_id,
          chatId: row.scope_chat_id,
          status: row.status,
          chunkCount: row.chunk_count,
          tokenCount: row.token_count,
          updatedAt: row.updated_at,
          ...(row.title !== null ? { title: row.title, } : {}),
        },
        chunks: chunks.map((chunk,) => ({
          id: chunk.id,
          index: chunk.chunk_index,
          content: chunk.content,
          tokenEstimate: chunk.token_estimate,
          startOffset: chunk.start_offset,
          endOffset: chunk.end_offset,
        })),
      },);
    },)
    .delete(`${prefix}/rag/documents/:id`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (userId instanceof Response) { return userId; }

      const { userRole, } = requestAuth(ctx,);
      const authorized = await authorizeDocumentManage(ctx.params.id, userId, userRole,);
      if (authorized instanceof Response) { return authorized; }

      // Chunks, embeddings and FTS rows follow via cascade/triggers (053).
      await database.deleteFrom("rag_documents",).where("id", "=", authorized.id,).execute();
      return jsonNoContent();
    }, {
      ...routeSpec({
        response: { 204: t.Void(), },
        summary: "Delete a RAG document",
        description:
          "Scope-gated delete (uploader, world owner or admin; chat participants cannot manage); every deny answers the 404 document envelope.",
        tags: ["RAG",],
      },),
    },)
    .post(`${prefix}/rag/documents/:id/reindex`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (userId instanceof Response) { return userId; }

      const { userRole, } = requestAuth(ctx,);
      const authorized = await authorizeDocumentManage(ctx.params.id, userId, userRole,);
      if (authorized instanceof Response) { return authorized; }

      let result;
      try {
        result = await service.reindex(authorized.id,);
      } catch {
        return jsonError({
          message: "RAG reindex failed",
          status: HttpStatus.InternalServerError,
          code: ErrorCode.ServerError,
        },);
      }

      if (result.status === "failed") {
        const embedding = result.reason?.startsWith("embedding_failed",) ?? false;
        return jsonError({
          message: result.reason ?? "RAG reindex failed",
          status: embedding ? HttpStatus.BadGateway : HttpStatus.BadRequest,
          code: embedding ? ErrorCode.BadGateway : ErrorCode.BadRequest,
        },);
      }

      return jsonResponse({
        documentId: result.documentId,
        status: result.status,
        chunks: result.chunks,
        embeddingIds: result.embeddingIds,
      },);
    }, {
      ...routeSpec({
        response: {
          200: t.Object({
            documentId: t.String(),
            status: t.String(),
            chunks: t.Number(),
            embeddingIds: t.Array(t.String(),),
          },),
          400: ErrorResponse,
          502: ErrorResponse,
        },
        summary: "Reindex a RAG document",
        description:
          "Re-embeds the stored chunks of a document with the current embedding model (same scope gate as delete).",
        tags: ["RAG",],
      },),
    },)
    .get(`${prefix}/rag/retrieve`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (userId instanceof Response) { return userId; }

      const url = new URL(ctx.request.url,);
      const query = (url.searchParams.get("q",) ?? "").trim();
      const worldId = stringField(url.searchParams.get("worldId",),);
      if (!query) {
        return jsonError({ message: "q is required", status: HttpStatus.BadRequest, code: ErrorCode.BadRequest, },);
      }

      if (!worldId) {
        return jsonError({
          message: "worldId is required",
          status: HttpStatus.BadRequest,
          code: ErrorCode.BadRequest,
        },);
      }

      const { userRole, } = requestAuth(ctx,);
      const denied = await requireWorldAccess(database, worldId, userId, userRole,);
      if (denied) { return denied; }

      let topK = DEFAULT_ROUTE_TOP_K;
      const rawTopK = url.searchParams.get("topK",);
      if (rawTopK !== null) {
        const parsed = Number(rawTopK,);
        if (!Number.isInteger(parsed,) || parsed < 1) {
          return jsonError({
            message: "topK must be a positive integer",
            status: HttpStatus.BadRequest,
            code: ErrorCode.BadRequest,
          },);
        }

        topK = Math.min(parsed, MAX_ROUTE_TOP_K,);
      }

      try {
        const chunks = await service.retrieve(query, { scope: { worldId, userId, }, topK, },);
        return jsonResponse({ chunks, },);
      } catch {
        return jsonError({
          message: "RAG retrieval failed",
          status: HttpStatus.InternalServerError,
          code: ErrorCode.ServerError,
        },);
      }
    },);
}

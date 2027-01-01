// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG upload/ingest HTTP surface extracted from rag.ts: POST /rag/documents
 * with its rate-limit gate, scope resolution, and ingest wiring.
 */
import { checkChatAccess, } from "../chat/service";
import type { ResolvedRagConfig, } from "../config/sections/rag";
import { type RateLimiter, rateLimitHeaders, } from "../middleware/rate-limit";
import type { RagService, } from "../rag";
import { extractPdfText, } from "../rag/ingest/extract";
import type { EmbedFn, IngestResult, RagScope, } from "../rag/ingest/types";
import { ErrorResponse, } from "../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, requireAuth, } from "./http-utils";
import { type HandlerOpts, } from "./http-utils/handler-context";
import { parseRagUpload, type RagPdfExtractor, } from "./rag-upload-parse";
import { requireWorldOwner, } from "./worlds/access";

import { Elysia, t, } from "elysia";

/** Route options for the upload surface: database, RAG service, limiter, config, and hooks. */
export interface RagUploadRoutesOpts extends HandlerOpts {
  service: RagService;
  uploadLimiter: RateLimiter;
  rag: ResolvedRagConfig;
  embed?: EmbedFn;
  extractPdf?: RagPdfExtractor;
}

/**
 * Build the RAG upload HTTP route (POST /rag/documents).
 * @param opts - database, RAG service, upload limiter, upload knobs, and hooks
 * @param prefix - route prefix (default `/api`)
 * @returns Elysia plugin with the upload endpoint
 */
export function ragUploadRoutes(opts: RagUploadRoutesOpts, prefix = "/api",) {
  const { database, service, uploadLimiter, rag, embed, extractPdf, } = opts;

  return new Elysia({ name: "rag-upload", },)
    .post(`${prefix}/rag/documents`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const { userId, userRole, } = auth;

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

      const parsed = await parseRagUpload(ctx.request, rag.uploadMaxBytes, extractPdf ?? extractPdfText,);
      if (parsed instanceof Response) { return parsed; }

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
        }, { embeddings: embed !== undefined, maxChunksPerDoc: rag.maxChunksPerDoc, },);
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
    }, {
      parse: "none",
      response: {
        200: t.Any(),
        201: t.Any(),
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
        429: ErrorResponse,
        500: ErrorResponse,
        502: ErrorResponse,
      },
    },);
}

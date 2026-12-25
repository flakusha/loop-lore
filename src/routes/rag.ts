// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * World-scoped RAG HTTP surface: upload/ingest, document read, and retrieval.
 *
 * Uploads require world mutation access (`requireWorldOwner`) or, with a
 * `chatId`, chat access (the world is derived from the chat row); reads and
 * retrieval require world access (`requireWorldAccess`). Uploads default to
 * lexical-only ingestion unless an embed hook is configured on the route.
 */
import type { Config, } from "../config/schema";
import { resolveRagConfig, } from "../config/sections/rag";
import { createRateLimiter, type RateLimiter, } from "../middleware/rate-limit";
import { createRagService, } from "../rag";
import type { EmbedFn, } from "../rag/ingest/types";
import {
  ErrorResponse,
  RagHistoryResponse,
} from "../validation/schemas";
import {
  ErrorCode,
  HttpStatus,
  jsonError,
  jsonResponse,
  requireAuth,
  requireUserId,
} from "./http-utils";
import { type HandlerOpts, } from "./http-utils/handler-context";
import { ragConfigRoutes, } from "./rag-config";
import { ragDocumentManageRoutes, } from "./rag-document-manage";
import { ragDocumentReadRoutes, } from "./rag-document-read";
import {
  MAX_ROUTE_TOP_K,
  QUERY_LIMIT_MAX_REQUESTS,
  QUERY_LIMIT_WINDOW_MS,
  ragQueryRoutes,
  stringField,
} from "./rag-query";
import { ragUploadRoutes, } from "./rag-upload";
import { type RagPdfExtractor, } from "./rag-upload-parse";
import { requireWorldAccess, } from "./worlds/access";

import { Elysia, t, } from "elysia";

export type { RagPdfExtractor, } from "./rag-upload-parse";

/** Route options: database plus optional embed / PDF-extraction hooks. */
export interface RagRouteOpts extends HandlerOpts {
  embed?: EmbedFn;
  extractPdf?: RagPdfExtractor;
  config?: Config;
  /** Per-user upload limiter; defaults to the module singleton below. */
  uploadLimiter?: RateLimiter;
  /** Per-user query limiter override (tests); defaults to the RQ-5 60/min bucket. */
  queryLimiter?: RateLimiter;
}

// ponytail: 10 uploads/min/user constant; move to the F4 `rag` config section when it lands.
const defaultUploadLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 10, },);

/**
 * Build the world-scoped RAG HTTP routes.
 * @param opts - database and optional embed hook
 * @param prefix - route prefix (default `/api`)
 * @returns Elysia plugin with upload/read/retrieve endpoints
 */
export function ragRoutes(opts: RagRouteOpts, prefix = "/api",) {
  const { database, embed, extractPdf, queryLimiter, } = opts;
  const limiter = queryLimiter ?? createRateLimiter({
    windowMs: QUERY_LIMIT_WINDOW_MS,
    maxRequests: QUERY_LIMIT_MAX_REQUESTS,
  },);

  const rag = resolveRagConfig(opts.config?.rag,);
  const uploadLimiter = opts.uploadLimiter ?? defaultUploadLimiter;

  const service = createRagService({
    db: database,
    ...(embed !== undefined ? { embed, } : {}),
  },);

  return new Elysia({ name: "rag", },)
    .use(
      ragUploadRoutes({
        database,
        service,
        uploadLimiter,
        rag,
        ...(embed !== undefined ? { embed, } : {}),
        ...(extractPdf !== undefined ? { extractPdf, } : {}),
      }, prefix,),
    )
    .use(ragDocumentReadRoutes({ database, }, prefix,),)
    .use(ragQueryRoutes({ database, limiter, service, }, prefix,),)
    .use(ragConfigRoutes(prefix,),)
    .get(`${prefix}/rag/history`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (userId instanceof Response) { return userId; }

      // Ephemeral/empty v1 (RQ-1): no per-user history rows are stored and
      // query text is never persisted (RD-9/R2-8). The metadata-only shape
      // is pinned now so a later storing slice can fill it additively.
      return jsonResponse({ items: [], },);
    }, {
      response: { 200: RagHistoryResponse, 401: ErrorResponse, },
      detail: {
        summary: "Get RAG query history",
        description:
          "Metadata-only history (timestamp, surface, hit count — never query text). Empty in v1: no query history is stored (RQ-1).",
        tags: ["RAG",],
      },
    },)
    .use(ragDocumentManageRoutes({ database, service, }, prefix,),)
    .get(`${prefix}/rag/retrieve`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const { userId, userRole, } = auth;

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

      const denied = await requireWorldAccess(database, worldId, userId, userRole,);
      if (denied) { return denied; }

      let topK = rag.topK;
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
        const chunks = await service.retrieve(query, {
          scope: { worldId, userId, },
          topK,
          minScore: rag.minScore,
          maxTokens: rag.maxTokens,
          timeoutMs: rag.retrieveTimeoutMs,
        },);

        return jsonResponse({ chunks, },);
      } catch {
        return jsonError({
          message: "RAG retrieval failed",
          status: HttpStatus.InternalServerError,
          code: ErrorCode.ServerError,
        },);
      }
    }, {
      response: {
        200: t.Any(),
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        500: ErrorResponse,
      },
    },);
}

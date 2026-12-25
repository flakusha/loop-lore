// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 915 — 2026-12-25: wave response-map additions outgrew the 879 allowance (dev proven green at old value; branch-caused)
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
import type { Config, } from "../config/schema";
import { resolveRagConfig, } from "../config/sections/rag";
import { createRateLimiter, type RateLimiter, rateLimitHeaders, } from "../middleware/rate-limit";
import { createRagService, } from "../rag";
import {
  extractPdfText,
  MAX_PDF_UPLOAD_BYTES,
  RagExtractError,
  resolveRagUploadKind,
} from "../rag/ingest/extract";
import type { EmbedFn, IngestResult, RagScope, } from "../rag/ingest/types";
import { safeJsonParse, safeJsonStringify, } from "../utils";
import {
  ErrorResponse,
  RagConfigResponse,
  RagDocumentListQuery,
  RagDocumentListResponse,
  RagHistoryResponse,
  RagQueryBody,
  RagQueryResponse,
} from "../validation/schemas";
import {
  ErrorCode,
  HttpStatus,
  jsonError,
  jsonNoContent,
  jsonPaginated,
  jsonResponse,
  notFoundResponse,
  requireAuth,
  requireUserId,
  routeSpec,
} from "./http-utils";
import { type HandlerOpts, } from "./http-utils/handler-context";
import { requireWorldAccess, requireWorldOwner, } from "./worlds/access";

import { Elysia, t, } from "elysia";

const MAX_ROUTE_TOP_K = 20;
const DEFAULT_ROUTE_TOP_K = 8;
const DEFAULT_LIST_PAGE = 1;
const DEFAULT_LIST_PAGE_SIZE = 20;
const MAX_LIST_PAGE_SIZE = 100;

/** PDF text extractor seam (F5b); production defaults to the binary-backed extractor. */
export type RagPdfExtractor = (bytes: Uint8Array,) => Promise<string>;

/**
 * Per-user query budget (RQ-5 pin: 60 queries/min/user, shared by POST
 * /query and /query/stream). Constant by Y-6: the F4 rag config section
 * landed without it; RagRouteOpts.queryLimiter overrides in tests.
 */
const QUERY_LIMIT_WINDOW_MS = 60_000;
const QUERY_LIMIT_MAX_REQUESTS = 60;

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

async function parseRagUpload(
  request: Request,
  maxBytes: number,
  extractPdf: RagPdfExtractor,
): Promise<ParsedUpload | Response> {
  const contentType = (request.headers.get("content-type",) ?? "").toLowerCase();

  if (contentType.includes("application/json",)) {
    const raw = await request.text();
    if (new TextEncoder().encode(raw,).length > maxBytes) { return tooLargeResponse(); }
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
    if (file && file.size > maxBytes) { return tooLargeResponse(); }
    if (file && file.size > MAX_PDF_UPLOAD_BYTES) { return tooLargeResponse(); }
    const formText = file ? undefined : stringField(form.get("text",),);
    if (!file && !formText) {
      return jsonError({
        message: "file or text is required",
        status: HttpStatus.BadRequest,
        code: ErrorCode.BadRequest,
      },);
    }

    // File kind is sniffed from the bytes, never the declared MIME alone:
    // PDFs go through text extraction (F5b), UTF-8 text passes through,
    // mismatches and other binaries are loud 422 rejects.
    let text: string;
    let fileMimeType = file?.type || "text/plain";
    if (file) {
      const bytes = new Uint8Array(await file.arrayBuffer(),);
      let kind: "pdf" | "text";
      try {
        kind = resolveRagUploadKind(bytes, file.type,);
      } catch (error: unknown) {
        if (error instanceof RagExtractError) {
          return jsonError({
            message: error.message,
            status: HttpStatus.UnprocessableEntity,
            code: ErrorCode.ValidationError,
          },);
        }

        throw error;
      }

      if (kind === "pdf") {
        try {
          text = await extractPdf(bytes,);
        } catch (error: unknown) {
          if (error instanceof RagExtractError) {
            return jsonError({
              message: error.message,
              status: HttpStatus.UnprocessableEntity,
              code: ErrorCode.ValidationError,
            },);
          }

          throw error;
        }

        fileMimeType = "application/pdf";
      } else {
        text = await file.text();
      }
    } else {
      text = formText!;
    }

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

    if (new TextEncoder().encode(text,).length > maxBytes) { return tooLargeResponse(); }
    const title = stringField(form.get("title",),) ?? (file?.name || undefined);
    const sourceUri = stringField(form.get("sourceUri",),);
    return {
      ...(worldId !== undefined ? { worldId, } : {}),
      ...(chatId !== undefined ? { chatId, } : {}),
      text,
      sourceKey: stringField(form.get("sourceId",),) ?? file?.name ?? randomUUID(),
      mimeType: fileMimeType,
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

interface ParsedQuery {
  query: string;
  topK: number;
  worldId?: string;
  chatId?: string;
}

/**
 * Manual JSON parse for POST /rag/query (mirrors the upload JSON branch;
 * the declared RagQueryBody schema documents the same shape). The query
 * text is never logged anywhere (RD-9).
 * @param request - incoming request with a JSON body
 * @returns parsed query fields or an error Response
 */
async function parseRagQuery(request: Request,): Promise<ParsedQuery | Response> {
  const raw = await request.text();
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
  const query = typeof obj.query === "string" ? obj.query.trim() : "";
  if (!query) {
    return jsonError({ message: "query is required", status: HttpStatus.BadRequest, code: ErrorCode.BadRequest, },);
  }

  let topK = DEFAULT_ROUTE_TOP_K;
  if (obj.topK !== undefined) {
    if (typeof obj.topK !== "number" || !Number.isInteger(obj.topK,) || obj.topK < 1) {
      return jsonError({
        message: "topK must be a positive integer",
        status: HttpStatus.BadRequest,
        code: ErrorCode.BadRequest,
      },);
    }

    topK = Math.min(obj.topK, MAX_ROUTE_TOP_K,);
  }

  const scopeRaw = obj.scope !== null && typeof obj.scope === "object" && !Array.isArray(obj.scope,)
    ? obj.scope as Record<string, unknown>
    : undefined;

  const worldId = scopeRaw ? stringField(scopeRaw.worldId,) : undefined;
  const chatId = scopeRaw ? stringField(scopeRaw.chatId,) : undefined;

  return {
    query,
    topK,
    ...(worldId !== undefined ? { worldId, } : {}),
    ...(chatId !== undefined ? { chatId, } : {}),
  };
}

/**
 * @param raw - raw query param
 * @param fallback - value when the param is absent
 * @returns the parsed positive integer, the fallback, or null when invalid
 */
function parsePositiveInt(raw: string | null, fallback: number,): number | null {
  if (raw === null) { return fallback; }
  const parsed = Number(raw,);
  return Number.isInteger(parsed,) && parsed >= 1 ? parsed : null;
}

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

  // Shared query-scope resolution (POST /rag/query[/stream]): chat scope
  // wins like the upload branch; otherwise world scope behind the access
  // check. Retrieval still runs through the dev scope clause (AND of the
  // provided dimensions) — the F2 NULL-tolerant clause is a sibling lane.
  async function resolveQueryScope(
    userId: string,
    userRole: string | null,
    worldId: string | undefined,
    chatId: string | undefined,
  ): Promise<RagScope | Response> {
    if (chatId !== undefined) {
      const access = await checkChatAccess(database, chatId, userId, userRole,);
      if (!access.ok) {
        return jsonError({ message: "Chat not found", status: HttpStatus.NotFound, },);
      }

      const chat = await database
        .selectFrom("chats",)
        .select("world_id",)
        .where("id", "=", chatId,)
        .executeTakeFirst();

      const derivedWorldId = chat?.world_id ?? undefined;

      return {
        userId,
        chatId,
        ...(derivedWorldId !== undefined ? { worldId: derivedWorldId, } : {}),
      };
    }

    if (worldId === undefined) {
      return jsonError({
        message: "worldId is required",
        status: HttpStatus.BadRequest,
        code: ErrorCode.BadRequest,
      },);
    }

    const denied = await requireWorldAccess(database, worldId, userId, userRole,);
    if (denied) { return denied; }

    return { worldId, };
  }

  // 429 gate shared by query + stream (RQ-5 bucket). Never logs query text (RD-9).
  function rateLimitedResponse(userId: string,): Response | null {
    const result = limiter.consume(userId,);
    if (result.allowed) { return null; }

    const base = jsonError({
      message: "Too many RAG queries",
      status: HttpStatus.TooManyRequests,
      code: ErrorCode.TooManyRequests,
    },);

    const headers = new Headers(base.headers,);
    for (const [name, value,] of Object.entries(rateLimitHeaders(result, result.resetSec,),)) {
      headers.set(name, value,);
    }

    return new Response(base.body, { status: base.status, headers, },);
  }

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
    },)
    .get(`${prefix}/rag/documents/:id`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const { userId, userRole, } = auth;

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
    }, {
      response: {
        200: t.Any(),
        401: ErrorResponse,
        404: ErrorResponse,
      },
    },)
    .get(`${prefix}/rag/documents`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const { userId, userRole, } = auth;

      const url = new URL(ctx.request.url,);
      const worldId = stringField(url.searchParams.get("worldId",),);
      const chatId = stringField(url.searchParams.get("chatId",),);

      // Same scope gates as query: chat wins, else world behind access check.
      let scopeColumn: "scope_world_id" | "scope_chat_id";
      let scopeValue: string;
      if (chatId !== undefined) {
        const access = await checkChatAccess(database, chatId, userId, userRole,);
        if (!access.ok) {
          return jsonError({ message: "Chat not found", status: HttpStatus.NotFound, },);
        }

        scopeColumn = "scope_chat_id";
        scopeValue = chatId;
      } else if (worldId !== undefined) {
        const denied = await requireWorldAccess(database, worldId, userId, userRole,);
        if (denied) { return denied; }
        scopeColumn = "scope_world_id";
        scopeValue = worldId;
      } else {
        return jsonError({
          message: "worldId is required",
          status: HttpStatus.BadRequest,
          code: ErrorCode.BadRequest,
        },);
      }

      const page = parsePositiveInt(url.searchParams.get("page",), DEFAULT_LIST_PAGE,);
      const pageSizeRaw = parsePositiveInt(url.searchParams.get("pageSize",), DEFAULT_LIST_PAGE_SIZE,);
      if (page === null || pageSizeRaw === null) {
        return jsonError({
          message: "page and pageSize must be positive integers",
          status: HttpStatus.BadRequest,
          code: ErrorCode.BadRequest,
        },);
      }

      const pageSize = Math.min(pageSizeRaw, MAX_LIST_PAGE_SIZE,);

      let base = database.selectFrom("rag_documents",).where(scopeColumn, "=", scopeValue,);
      if (scopeColumn === "scope_world_id") {
        // A world-wide list must not enumerate chat-scoped docs (chat access
        // is their boundary, cf. GET /documents/:id) or another user's
        // private user-stamped docs; public docs stay listed.
        base = base.where((eb,) =>
          eb.and([
            eb("scope_chat_id", "is", null,),
            eb.or([
              eb("visibility", "=", "public",),
              eb("scope_user_id", "is", null,),
              eb("scope_user_id", "=", userId,),
            ],),
          ],)
        );
      }

      const totalRow = await base
        .select((eb,) => eb.fn.countAll<number>().as("count",))
        .executeTakeFirst();

      const rows = await base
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
        .orderBy("updated_at", "desc",)
        .orderBy("id", "desc",)
        .limit(pageSize,)
        .offset((page - 1) * pageSize,)
        .execute();

      // Metadata only (B11): no chunk text ever leaves this endpoint.
      const data = rows.map((row,) => ({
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
      }));

      return jsonPaginated(data, Number(totalRow?.count ?? 0,), page, pageSize,);
    }, {
      query: RagDocumentListQuery,
      response: {
        200: RagDocumentListResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "List RAG documents",
        description:
          "Metadata-only paginated document list for one scope (worldId or chatId); never includes chunk text.",
        tags: ["RAG",],
      },
    },)
    .post(`${prefix}/rag/query`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const { userId, userRole, } = auth;

      const parsed = await parseRagQuery(ctx.request,);
      if (parsed instanceof Response) { return parsed; }
      const scope = await resolveQueryScope(userId, userRole, parsed.worldId, parsed.chatId,);
      if (scope instanceof Response) { return scope; }

      const limited = rateLimitedResponse(userId,);
      if (limited) { return limited; }

      try {
        const chunks = await service.retrieve(parsed.query, { scope, topK: parsed.topK, },);
        return jsonResponse({ chunks, },);
      } catch {
        return jsonError({
          message: "RAG retrieval failed",
          status: HttpStatus.InternalServerError,
          code: ErrorCode.ServerError,
        },);
      }
    }, {
      parse: "none",
      body: RagQueryBody,
      response: {
        200: RagQueryResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        429: ErrorResponse,
        500: ErrorResponse,
      },
      detail: {
        summary: "Query RAG documents",
        description:
          "Scope-gated hybrid retrieval over ingested documents. Body: {query, topK?, scope?}; model field dropped (P1). Query text is never logged (RD-9).",
        tags: ["RAG",],
      },
    },)
    .post(`${prefix}/rag/query/stream`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const { userId, userRole, } = auth;

      const parsed = await parseRagQuery(ctx.request,);
      if (parsed instanceof Response) { return parsed; }
      const scope = await resolveQueryScope(userId, userRole, parsed.worldId, parsed.chatId,);
      if (scope instanceof Response) { return scope; }

      const limited = rateLimitedResponse(userId,);
      if (limited) { return limited; }

      const chunks = await service.retrieve(parsed.query, { scope, topK: parsed.topK, },).catch(() => null);
      if (chunks === null) {
        return jsonError({
          message: "RAG retrieval failed",
          status: HttpStatus.InternalServerError,
          code: ErrorCode.ServerError,
        },);
      }

      // ponytail: the retriever is batch-only today, so the SSE transport
      // carries one results event then done — no token streaming exists to
      // forward. Upgrade path: stream fusion candidates if they ever stream.
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller,) {
          const payload = safeJsonStringify({ chunks, },);
          controller.enqueue(encoder.encode("event: results\ndata: " + (payload.ok ? payload.value : "{}") + "\n\n",),);
          controller.enqueue(encoder.encode("event: done\ndata: {}\n\n",),);
          controller.close();
        },
      },);

      return new Response(stream, {
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache", },
      },);
    }, {
      parse: "none",
      body: RagQueryBody,
      response: {
        200: t.Any(),
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        429: ErrorResponse,
        500: ErrorResponse,
      },
      detail: {
        summary: "Query RAG documents (streaming)",
        description: "SSE variant of POST /rag/query: one results event then done. Query text is never logged (RD-9).",
        tags: ["RAG",],
      },
    },)
    .get(`${prefix}/rag/config`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (userId instanceof Response) { return userId; }

      return jsonResponse({
        topK: { default: DEFAULT_ROUTE_TOP_K, max: MAX_ROUTE_TOP_K, },
        queryRateLimit: { windowMs: QUERY_LIMIT_WINDOW_MS, maxRequests: QUERY_LIMIT_MAX_REQUESTS, },
      },);
    }, {
      response: { 200: RagConfigResponse, 401: ErrorResponse, },
      detail: {
        summary: "Get RAG query configuration",
        description:
          "Surface metadata for the RAG query endpoints (defaults and rate-limit budget). No secrets, no per-user state.",
        tags: ["RAG",],
      },
    },)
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
    .delete(`${prefix}/rag/documents/:id`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const { userId, userRole, } = auth;

      const authorized = await authorizeDocumentManage(ctx.params.id, userId, userRole,);
      if (authorized instanceof Response) { return authorized; }

      // Chunks, embeddings and FTS rows follow via cascade/triggers (053).
      await database.deleteFrom("rag_documents",).where("id", "=", authorized.id,).execute();
      return jsonNoContent();
    }, {
      ...routeSpec({
        response: {
          204: t.Void(),
          401: ErrorResponse,
          404: ErrorResponse,
        },
        summary: "Delete a RAG document",
        description:
          "Scope-gated delete (uploader, world owner or admin; chat participants cannot manage); every deny answers the 404 document envelope.",
        tags: ["RAG",],
      },),
    },)
    .post(`${prefix}/rag/documents/:id/reindex`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const { userId, userRole, } = auth;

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
          401: ErrorResponse,
          404: ErrorResponse,
          500: ErrorResponse,
          502: ErrorResponse,
        },
        summary: "Reindex a RAG document",
        description:
          "Re-embeds the stored chunks of a document with the current embedding model (same scope gate as delete).",
        tags: ["RAG",],
      },),
    },)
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

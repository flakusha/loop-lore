// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG query HTTP surface extracted from rag.ts: POST /rag/query and
 * POST /rag/query/stream with their parse, scope, and rate-limit helpers.
 */
import { checkChatAccess, } from "../chat/service";
import { type ResolvedRagConfig, resolveRagConfig, } from "../config/sections/rag";
import { type RateLimiter, rateLimitHeaders, } from "../middleware/rate-limit";
import type { RagService, } from "../rag";
import type { RagScope, } from "../rag/ingest/types";
import { safeJsonParse, safeJsonStringify, } from "../utils";
import { ErrorResponse, RagQueryBody, RagQueryResponse, } from "../validation/schemas";
import {
  ErrorCode,
  HttpStatus,
  jsonError,
  jsonResponse,
  requireAuth,
} from "./http-utils";
import { type HandlerOpts, } from "./http-utils/handler-context";
import { requireWorldAccess, } from "./worlds/access";

import { Elysia, t, } from "elysia";

const MAX_ROUTE_TOP_K = 20;
const DEFAULT_ROUTE_TOP_K = 8;

/**
 * Per-user query budget (RQ-5 pin: 60 queries/min/user, shared by POST
 * /query and /query/stream). Constant by Y-6: the F4 rag config section
 * landed without it; RagRouteOpts.queryLimiter overrides in tests.
 */
const QUERY_LIMIT_WINDOW_MS = 60_000;
const QUERY_LIMIT_MAX_REQUESTS = 60;

function stringField(value: unknown,): string | undefined {
  if (typeof value !== "string") { return undefined; }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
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
async function parseRagQuery(request: Request, defaultTopK = DEFAULT_ROUTE_TOP_K,): Promise<ParsedQuery | Response> {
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

  let topK = defaultTopK;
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

/** Route options for the query surface: database, shared limiter, RAG service. */
export interface RagQueryRoutesOpts extends HandlerOpts {
  limiter: RateLimiter;
  service: RagService;
  /** Resolved rag config; defaults to RAG_DEFAULTS when omitted. */
  rag?: ResolvedRagConfig;
}

/**
 * Build the RAG query HTTP routes: query and its SSE stream variant.
 * @param opts - database, shared query limiter, and RAG service
 * @param prefix - route prefix (default `/api`)
 * @returns Elysia plugin with query and stream endpoints
 */
export function ragQueryRoutes(opts: RagQueryRoutesOpts, prefix = "/api",) {
  const { database, limiter, service, } = opts;
  const rag = opts.rag ?? resolveRagConfig(undefined,);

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

  return new Elysia({ name: "rag-query", },)
    .post(`${prefix}/rag/query`, async (ctx,) => {
      const auth = requireAuth(ctx,);
      if (auth instanceof Response) { return auth; }
      const { userId, userRole, } = auth;

      const parsed = await parseRagQuery(ctx.request, rag.topK,);
      if (parsed instanceof Response) { return parsed; }
      const scope = await resolveQueryScope(userId, userRole, parsed.worldId, parsed.chatId,);
      if (scope instanceof Response) { return scope; }

      const limited = rateLimitedResponse(userId,);
      if (limited) { return limited; }

      try {
        const chunks = await service.retrieve(parsed.query, {
          scope,
          topK: parsed.topK,
          lexicalWeight: rag.lexicalWeight,
          vectorWeight: rag.vectorWeight,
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

      const parsed = await parseRagQuery(ctx.request, rag.topK,);
      if (parsed instanceof Response) { return parsed; }
      const scope = await resolveQueryScope(userId, userRole, parsed.worldId, parsed.chatId,);
      if (scope instanceof Response) { return scope; }

      const limited = rateLimitedResponse(userId,);
      if (limited) { return limited; }

      const chunks = await service.retrieve(parsed.query, {
        scope,
        topK: parsed.topK,
        lexicalWeight: rag.lexicalWeight,
        vectorWeight: rag.vectorWeight,
        minScore: rag.minScore,
        maxTokens: rag.maxTokens,
        timeoutMs: rag.retrieveTimeoutMs,
      },).catch(() => null);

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
    },);
}

// Shared with the remaining routes in rag.ts (config, retrieve, upload/list).
export { DEFAULT_ROUTE_TOP_K, MAX_ROUTE_TOP_K, QUERY_LIMIT_MAX_REQUESTS, QUERY_LIMIT_WINDOW_MS, stringField, };

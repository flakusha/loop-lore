// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG API schemas (F6): POST /rag/query body + chunk results, metadata-only
 * document list summaries. Response shapes mirror the route handlers in
 * src/routes/rag.ts (jsonResponse merges a `meta` block into object bodies,
 * which TypeBox permits as an additional property).
 */
import { t, } from "elysia";

/** POST /rag/query (and /query/stream) request body. `model` was dropped (P1: no retriever counterpart). */
export const RagQueryBody = t.Object({
  query: t.String({ minLength: 1, maxLength: 5000, description: "Natural-language retrieval query (never logged, RD-9)", },),
  topK: t.Optional(t.Integer({ minimum: 1, description: "Max chunks to return; clamped server-side", },),),
  scope: t.Optional(t.Object({
    worldId: t.Optional(t.String({ minLength: 1, maxLength: 36, },),),
    chatId: t.Optional(t.String({ minLength: 1, maxLength: 36, },),),
  },),),
},);

/** One retrieved chunk in query responses (mirrors RetrievedChunk). */
export const RagChunkResult = t.Object({
  chunkId: t.String(),
  documentId: t.String(),
  sourceKind: t.String(),
  sourceId: t.String(),
  title: t.Optional(t.String(),),
  sourceUri: t.Optional(t.String(),),
  content: t.String(),
  score: t.Number(),
  cosineScore: t.Optional(t.Number(),),
  lexicalScore: t.Optional(t.Number(),),
  chunkIndex: t.Number(),
},);

/** POST /rag/query success body. */
export const RagQueryResponse = t.Object({
  chunks: t.Array(RagChunkResult,),
},);

/** Metadata-only document summary for the paginated list (never chunk text). */
export const RagDocumentSummary = t.Object({
  id: t.String(),
  sourceKind: t.String(),
  sourceId: t.String(),
  sourceUri: t.Union([t.String(), t.Null(),],),
  title: t.Optional(t.String(),),
  mimeType: t.String(),
  byteSize: t.Number(),
  worldId: t.Union([t.String(), t.Null(),],),
  chatId: t.Union([t.String(), t.Null(),],),
  status: t.String(),
  chunkCount: t.Number(),
  tokenCount: t.Number(),
  updatedAt: t.String(),
},);

/** GET /rag/documents paginated success body (jsonPaginated envelope). */
export const RagDocumentListResponse = t.Object({
  data: t.Array(RagDocumentSummary,),
  pagination: t.Object({
    total: t.Number(),
    page: t.Number(),
    pageSize: t.Number(),
    totalPages: t.Number(),
  },),
},);

/** GET /rag/documents query params (manual parse in the handler is authoritative; schema documents the surface). */
export const RagDocumentListQuery = t.Object({
  worldId: t.Optional(t.String(),),
  chatId: t.Optional(t.String(),),
  page: t.Optional(t.Numeric({ minimum: 1, default: 1, },),),
  pageSize: t.Optional(t.Numeric({ minimum: 1, maximum: 100, default: 20, },),),
},);

/** GET /rag/config success body (surface metadata, no secrets). */
export const RagConfigResponse = t.Object({
  topK: t.Object({
    default: t.Number(),
    max: t.Number(),
  },),
  queryRateLimit: t.Object({
    windowMs: t.Number(),
    maxRequests: t.Number(),
  },),
},);

/** GET /rag/history success body: ephemeral/empty v1 (RQ-1) — metadata-only shape, always empty until a storing slice lands. */
export const RagHistoryResponse = t.Object({
  items: t.Array(t.Object({
    timestamp: t.String(),
    surface: t.String(),
    hitCount: t.Number(),
  },),),
},);

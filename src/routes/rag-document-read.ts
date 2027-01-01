// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG document-read HTTP surface extracted from rag.ts: GET document by id
 * (with chunks) and the paginated metadata-only document list.
 */
import { checkChatAccess, } from "../chat/service";
import { ErrorResponse, RagDocumentListQuery, RagDocumentListResponse, } from "../validation/schemas";
import {
  ErrorCode,
  HttpStatus,
  jsonError,
  jsonPaginated,
  jsonResponse,
  notFoundResponse,
  requireAuth,
} from "./http-utils";
import { type HandlerOpts, } from "./http-utils/handler-context";
import { markdownResponse, wantsMarkdown, } from "./http-utils/markdown-negotiation";
import { stringField, } from "./rag-query";
import { requireWorldAccess, } from "./worlds/access";

import { Elysia, t, } from "elysia";

const DEFAULT_LIST_PAGE = 1;
const DEFAULT_LIST_PAGE_SIZE = 20;
const MAX_LIST_PAGE_SIZE = 100;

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

/** Route options for the document-read surface: database only. */
export type RagDocumentReadRoutesOpts = HandlerOpts;

/**
 * Build the RAG document-read HTTP routes (get by id and list).
 * @param opts - database
 * @param prefix - route prefix (default `/api`)
 * @returns Elysia plugin with document read endpoints
 */
export function ragDocumentReadRoutes(
  opts: RagDocumentReadRoutesOpts,
  prefix = "/api",
) {
  const { database, } = opts;

  return new Elysia({ name: "rag-document-read", },)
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
          "scope_user_id",
          "scope_world_id",
          "scope_chat_id",
          "visibility",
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
        // Match the world list: another user's private user-stamped doc stays
        // hidden from other world members even by direct id.
        if (
          row.scope_user_id !== null &&
          row.scope_user_id !== userId &&
          row.visibility !== "public"
        ) {
          return notFoundResponse("Document not found",);
        }
      } else if (row.scope_user_id === userId) {
        // Scope-less user-stamped docs are readable by their owner (matches retrieve/manage).
      } else if (row.visibility === "public") {
        // Scope-less public docs are readable without a scope dimension.
      } else {
        return notFoundResponse("Document not found",);
      }

      const chunks = await database
        .selectFrom("rag_chunks",)
        .select(["id", "chunk_index", "content", "token_estimate", "start_offset", "end_offset",],)
        .where("document_id", "=", row.id,)
        .orderBy("chunk_index", "asc",)
        .execute();

      // Markdown negotiation: identical scope gates above; chunk text is
      // already markdown-shaped, serialized verbatim under the title.
      const formatParam = new URL(ctx.request.url,).searchParams.get("format",);
      if (wantsMarkdown(ctx.request, formatParam,)) {
        const heading = row.title ?? row.source_id ?? "RAG document";
        const body = chunks.map((chunk,) => chunk.content).join("\n\n",);

        return markdownResponse(body.length > 0 ? `# ${heading}\n\n${body}\n` : `# ${heading}\n`, {
          request: ctx.request,
        },);
      }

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
    },);
}

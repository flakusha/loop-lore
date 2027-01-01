// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG document lifecycle routes extracted from rag.ts: scope-gated delete and
 * reindex, sharing the `authorizeDocumentManage` gate.
 */
import type { RagService, } from "../rag";
import { safeJsonParse, } from "../utils";
import { ErrorResponse, } from "../validation/schemas";
import {
  ErrorCode,
  HttpStatus,
  jsonError,
  jsonNoContent,
  jsonResponse,
  notFoundResponse,
  requireAuth,
  routeSpec,
} from "./http-utils";
import { type HandlerOpts, } from "./http-utils/handler-context";
import { requireWorldOwner, } from "./worlds/access";

import { Elysia, t, } from "elysia";

/** Route options for the document lifecycle surface: database plus RAG service. */
export interface RagDocumentManageRoutesOpts extends HandlerOpts {
  service: RagService;
}

/**
 * Build the RAG document lifecycle HTTP routes (delete and reindex).
 * @param opts - database and RAG service
 * @param prefix - route prefix (default `/api`)
 * @returns Elysia plugin with delete/reindex endpoints
 */
export function ragDocumentManageRoutes(
  opts: RagDocumentManageRoutesOpts,
  prefix = "/api",
) {
  const { database, service, } = opts;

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

  return new Elysia({ name: "rag-document-manage", },)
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
    },);
}

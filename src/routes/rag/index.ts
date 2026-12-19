// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG document upload route.
 *
 * POST /api/v1/rag/documents - ingest one text document into the RAG store.
 * Accepts JSON (`{ text, title?, sourceId?, sourceKind?, mimeType?, chatId?, worldId? }`)
 * or multipart/form-data with a `file` field plus the same optional fields.
 *
 * The authenticated user always owns the stored document. A `chatId` is
 * authorized through the shared chat-access check and its world is derived
 * from the chat row, so retrieval (which filters on the same tuple) can only
 * ever see documents ingested for that exact chat. A bare `worldId` is
 * authorized by world ownership (or `admin.world`).
 */
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { checkChatAccess, } from "../../chat/service";
import type { DB, } from "../../db";
import { hashText, } from "../../rag/ingest/hash";
import type { EmbedFn, RagSourceKind, } from "../../rag/ingest/types";
import { createRagService, } from "../../rag/service";
import { can, } from "../../users/permissions";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas/primitives";
import { HttpStatus, jsonError, requireUserId, } from "../http-utils";

/** Options for {@link ragRoutes}. */
export interface RagRoutesOptions {
  database: Kysely<DB>;
  /**
   * Test seam: override the embedding transport. Production omits it and the
   * service falls back to the shared provider.
   */
  embed?: EmbedFn;
}

/** Parsed upload body, independent of the wire format. */
interface UploadInput {
  text: string;
  title?: string;
  sourceId?: string;
  sourceKind?: RagSourceKind;
  mimeType?: string;
  chatId?: string;
  worldId?: string;
}

const SOURCE_KINDS: readonly RagSourceKind[] = [
  "openwebui_knowledge",
  "asset_text",
  "note",
  "manual",
];

function optionalString(value: unknown,): string | undefined {
  if (typeof value !== "string") { return undefined; }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function toSourceKind(value: unknown,): RagSourceKind {
  return typeof value === "string" && (SOURCE_KINDS as readonly string[]).includes(value,)
    ? value as RagSourceKind
    : "manual";
}

/** Site role carried by the global derive, narrowed without an inline cast. */
function siteRole(ctx: unknown,): string | null {
  if (ctx !== null && typeof ctx === "object" && "userRole" in ctx) {
    return typeof ctx.userRole === "string" ? ctx.userRole : null;
  }

  return null;
}

/**
 * Read the upload payload from JSON or multipart form data.
 * @param request - incoming request
 * @returns parsed input, or a 400 response when the payload is unusable
 */
async function readUpload(request: Request,): Promise<UploadInput | Response> {
  const contentType = request.headers.get("content-type",) ?? "";

  if (contentType.includes("multipart/form-data",)) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return jsonError({ message: "Failed to parse multipart upload", status: HttpStatus.BadRequest, },);
    }

    const file = form.get("file",);
    if (!(file instanceof File)) {
      return jsonError({ message: "file field is required", status: HttpStatus.BadRequest, },);
    }

    return {
      text: await file.text(),
      title: optionalString(form.get("title",),) ?? file.name,
      sourceId: optionalString(form.get("sourceId",),) ?? file.name,
      sourceKind: toSourceKind(form.get("sourceKind",),),
      mimeType: file.type || undefined,
      chatId: optionalString(form.get("chatId",),),
      worldId: optionalString(form.get("worldId",),),
    };
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return jsonError({ message: "Expected a JSON body or multipart/form-data", status: HttpStatus.BadRequest, },);
  }

  if (raw === null || typeof raw !== "object") {
    return jsonError({ message: "Expected a JSON object body", status: HttpStatus.BadRequest, },);
  }

  const body = raw as Record<string, unknown>;
  const text = optionalString(body.text,);
  if (text === undefined) {
    return jsonError({ message: "text is required", status: HttpStatus.BadRequest, },);
  }

  return {
    text,
    title: optionalString(body.title,),
    sourceId: optionalString(body.sourceId,),
    sourceKind: toSourceKind(body.sourceKind,),
    mimeType: optionalString(body.mimeType,),
    chatId: optionalString(body.chatId,),
    worldId: optionalString(body.worldId,),
  };
}

/**
 * RAG document upload plugin.
 * @param options - database handle plus the optional embedding test seam
 * @param prefix - route prefix (default `/api`)
 * @returns Elysia plugin exposing `POST {prefix}/rag/documents`
 */
export function ragRoutes({ database, embed, }: RagRoutesOptions, prefix = "/api",) {
  return new Elysia({ name: "rag", },).post(
    `${prefix}/rag/documents`,
    async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const userRole = siteRole(ctx,);

      const input = await readUpload(ctx.request,);
      if (input instanceof Response) { return input; }

      // Resolve and authorize the stored scope. A chat scope is the sharing
      // boundary retrieval filters on; its world always comes from the row.
      let worldId: string | undefined;
      if (input.chatId !== undefined) {
        const access = await checkChatAccess(database, input.chatId, userId, userRole,);
        if (!access.ok) {
          return jsonError({ message: "Chat not found", status: HttpStatus.NotFound, },);
        }

        const chat = await database
          .selectFrom("chats",)
          .select("world_id",)
          .where("id", "=", input.chatId,)
          .executeTakeFirst();

        worldId = chat?.world_id ?? undefined;
      } else if (input.worldId !== undefined) {
        const world = await database
          .selectFrom("worlds",)
          .select("owner_id",)
          .where("id", "=", input.worldId,)
          .executeTakeFirst();

        if (!world || (!can(userRole, "admin.world",) && world.owner_id !== userId)) {
          return jsonError({ message: "World not found", status: HttpStatus.NotFound, },);
        }

        worldId = input.worldId;
      }

      const service = createRagService({ db: database, ...(embed ? { embed, } : {}), },);
      const result = await service.ingest({
        sourceKind: input.sourceKind ?? "manual",
        sourceId: input.sourceId ?? input.title ?? hashText(input.text,),
        ...(input.title !== undefined ? { title: input.title, } : {}),
        ...(input.mimeType !== undefined ? { mimeType: input.mimeType, } : {}),
        text: input.text,
        scope: {
          userId,
          ...(worldId !== undefined ? { worldId, } : {}),
          ...(input.chatId !== undefined ? { chatId: input.chatId, } : {}),
        },
      },);

      if (result.status === "failed") {
        return jsonError({
          message: `Ingest failed: ${result.reason ?? "unknown"}`,
          status: HttpStatus.UnprocessableEntity,
        },);
      }

      return Response.json({ data: result, },);
    },
    {
      parse: "none",
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Upload a RAG document",
        description:
          "Ingest a text document (JSON body or multipart file upload) into the RAG store, scoped to the caller and optionally a chat or world the caller can access.",
        tags: ["RAG",],
      },
    },
  );
}

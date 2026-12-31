// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat dataset export route (D1).
 *
 * POST /api/v1/chats/:id/dataset-export
 * Owner/GM/admin only; returns the deterministic SFT manifest + JSONL preview.
 * Read-only: no dataset entity is persisted yet.
 */
import { Elysia, t, } from "elysia";
import { exportChatDataset, } from "../../datasets/export-chat";
import {
  DatasetValidationError,
  MAX_DATASET_MESSAGE_IDS,
  MAX_ID_CHARS,
} from "../../datasets/types";
import { ErrorResponse, } from "../../validation/schemas";
import type { HandlerOpts, } from "../chat-export/types";
import {
  badRequestResponse,
  forbiddenResponse,
  jsonResponse,
  notFoundResponse,
  requireUserId,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";

const ChatDatasetParams = t.Object({
  id: t.String({ minLength: 1, maxLength: MAX_ID_CHARS, },),
},);

const DatasetExportBody = t.Object({
  format: t.Optional(t.Literal("sft",),),
  messageIds: t.Optional(
    t.Array(t.String({ minLength: 1, maxLength: MAX_ID_CHARS, },), { maxItems: MAX_DATASET_MESSAGE_IDS, },),
  ),
},);

const DatasetExportResponse = t.Object({
  manifest: t.Object({
    version: t.Number(),
    format: t.String(),
    chatId: t.String(),
    rowCount: t.Number(),
    fingerprint: t.String(),
  },),
  jsonl: t.String(),
},);

/**
 * @param opts - database + optional config (render-time transforms)
 * @param prefix - route prefix (e.g. `/api/v1`)
 * @returns Elysia plugin with the chat dataset export route
 */
export function datasetExportRoutes({ database, config, }: HandlerOpts, prefix = "/api",) {
  return new Elysia({ name: "chats-dataset-export", },).post(
    `${prefix}/chats/:id/dataset-export`,
    async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const userRole = requestAuth(ctx,).userRole;
      const { id: chatId, } = ctx.params;
      const { messageIds, } = ctx.body;

      try {
        const result = await exportChatDataset(
          database,
          chatId,
          userId,
          userRole,
          config,
          messageIds !== undefined ? { messageIds, } : undefined,
        );

        if (!result.ok) {
          switch (result.error.code) {
            case "forbidden":
              return forbiddenResponse(result.error.message,);
            case "bad_request":
              return badRequestResponse(result.error.message,);
            case "not_found":
            default:
              return notFoundResponse(result.error.message,);
          }
        }

        return jsonResponse({
          manifest: result.dataset.manifest,
          jsonl: result.dataset.jsonl,
        },);
      } catch (error) {
        if (error instanceof DatasetValidationError) {
          return badRequestResponse(error.message,);
        }

        throw error;
      }
    },
    {
      params: ChatDatasetParams,
      body: DatasetExportBody,
      response: {
        200: DatasetExportResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Preview a deterministic SFT dataset export for a chat",
        description:
          "Builds a read-only SFT dataset (manifest + JSONL) from confirmed, visible user/assistant/character messages. Excludes system/tool/internal, hidden, non-confirmed, empty, and unresolved encrypted rows. Owner/GM/admin only.",
        tags: ["Chats", "Datasets",],
      },
    },
  );
}

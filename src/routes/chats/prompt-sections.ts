// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { type Context, Elysia, } from "elysia";
import {
  loadPromptSectionMetrics,
  PromptSectionActorNotFoundError,
} from "../../assistant/prompt-section-metrics";
import { checkChatAccess, } from "../../chat/service";
import {
  ChatIdParams,
  ErrorResponse,
  PromptSectionsQuery,
  SuccessResponse,
} from "../../validation/schemas";
import {
  HttpStatus,
  jsonError,
  jsonResponse,
  notFoundResponse,
  requireUserId,
} from "../http-utils";
import { serviceErrorToResponse, } from "../messages/helpers";
import type { HandlerOpts, } from "./types";

/** Auth fields injected by the global derive; absent from Elysia's inferred ctx. */
interface PromptSectionsCtx extends Context {
  userId?: string | null;
  userRole?: string | null;
}

/**
 * Prompt section metrics preview for a chat.
 *
 * `GET /api/v1/chats/:id/prompt-sections` runs the production prompt
 * assembler and returns only section name/chars/tokens/dropped plus total and
 * budget. No prompt text or message contents are returned, and nothing is
 * written.
 * @param opts
 * @param prefix
 * @returns Elysia route plugin
 */
export function promptSectionsRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;

  return new Elysia({ name: "chats-prompt-sections", },)
    .get(
      `${prefix}/chats/:id/prompt-sections`,
      async (ctx,) => {
        const identity = ctx as PromptSectionsCtx;
        const userId = requireUserId(identity,);
        if (typeof userId !== "string") { return userId; }

        const chatId = ctx.params.id;
        const access = await checkChatAccess(database, chatId, userId, identity.userRole ?? null,);
        if (!access.ok) { return serviceErrorToResponse(access.error,); }

        const query = ctx.query as
          | { actorId?: string; provider?: string; modelId?: string; action?: string }
          | undefined;

        try {
          return jsonResponse(
            await loadPromptSectionMetrics(database, config, chatId, userId, {
              actorId: query?.actorId,
              provider: query?.provider,
              modelId: query?.modelId,
              action: query?.action,
            },),
          );
        } catch (error) {
          if (error instanceof PromptSectionActorNotFoundError) {
            return notFoundResponse("Actor is not a participant of this chat",);
          }

          return jsonError({
            message: "Prompt section preview unavailable",
            status: HttpStatus.UnprocessableEntity,
          },);
        }
      },
      {
        params: ChatIdParams,
        query: PromptSectionsQuery,
        response: {
          200: SuccessResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
        detail: { summary: "Preview prompt section token metrics", tags: ["Chats",], },
      },
    );
}

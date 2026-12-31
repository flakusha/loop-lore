// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 276

import { Elysia, t, } from "elysia";
import {
  ChatIdParams,
  ErrorResponse,
  MessageIdParams,
  MessagesQuery,
  MessageVariantItemSchema,
  MessageVariantQuery,
  MessageReadQuery,
} from "../../validation/schemas";
import type { HandlerOpts, } from "./types";

import {
  getMessageHandler,
  getMessageVariantHandler,
  getMessageVariantsHandler,
  listMessagesHandler,
  MessageVariantPatchBody,
  patchMessageVariantHandler,
  type ReadHandlerDeps,
} from "./read-handlers";


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 276

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { messages: { ...; }; }; }; }; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function readRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;
  // BUG-regex-transform-runs-at-store-time-not-render-time: transforms
  // run on every render. Pulled out of opts.config once so the list
  // endpoints share the same array reference and avoid per-call array
  // re-traversal. `config.generation` is optional in test stubs.
  const regexTransforms = config.generation?.regexTransforms ?? [];
  const deps: ReadHandlerDeps = { database, config, regexTransforms, };

  return new Elysia({ name: "messages-read", },)
    .get(
      `${prefix}/chats/:id/messages`,
      async (ctx,) => listMessagesHandler(deps, ctx,),
      {
        params: ChatIdParams,
        query: MessagesQuery,
        response: {
          // t.Any(): negotiated markdown reads return text/markdown, not the JSON envelope.
          200: t.Any(),
          401: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "List messages",
          description:
            "List messages in a chat. Supports pagination and parent filtering for branching. spoilerFree=true restricts reads to the active branch chain.",
          tags: ["Messages",],
        },
      },
    )
    .get(
      `${prefix}/messages/:id`,
      async (ctx,) => getMessageHandler(deps, ctx,),
      {
        params: MessageIdParams,
        query: MessageReadQuery,
        response: {
          // t.Any(): negotiated markdown reads return text/markdown, not the JSON item.
          200: t.Any(),
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
      },
    )
    .get(
      `${prefix}/messages/:id/variants`,
      async (ctx,) => getMessageVariantsHandler(deps, ctx,),
      {
        params: MessageIdParams,
        query: MessageReadQuery,
        response: {
          200: t.Array(MessageVariantItemSchema,),
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
      },
    )
    // Selecting a variant by index (stateless readback by index; the
    // persisting write is the PATCH below, migration 061).
    .get(
      `${prefix}/messages/:id/variant`,
      async (ctx,) => getMessageVariantHandler(deps, ctx,),
      {
        params: MessageIdParams,
        query: MessageVariantQuery,
        response: {
          200: MessageVariantItemSchema,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
      },
    )
    .patch(
      `${prefix}/messages/:id/variant`,
      async (ctx,) => patchMessageVariantHandler(deps, ctx,),
      {
        params: MessageIdParams,
        body: MessageVariantPatchBody,
        response: {
          200: MessageVariantItemSchema,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
      },
    );
}

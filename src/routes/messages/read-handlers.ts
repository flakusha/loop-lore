// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { getMessageWithAccess, } from "../../chat/service";
import { formatMessagesMarkdown, } from "../chat-export/format";
import type { MessageData, } from "../chat-export/types";
import { requestAuth, } from "../http-utils/handler-context";
import { markdownResponse, wantsMarkdown, } from "../http-utils/markdown-negotiation";
import {
  enrichAttachments,
  isServiceError,
  parseToolCalls,
  parseToolResultMeta,
  serviceErrorToResponse,
} from "./helpers";
import { listChatMessagesPage, } from "./list-page";
import type { MessageListQuery, } from "./list-page";
import { resolveMessageContentForRender, } from "./render-message-content";

import {
} from "../../chat/spoiler-free";

import {
  isMessageInScope,
  requestSpoilerFree,
  resolveReadSpoilerScope,
  spoilerHiddenResponse,
} from "./read-handler-shared";
import type { ReadHandlerDeps, ReadRouteCtx, } from "./read-handler-shared";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

export async function listMessagesHandler(deps: ReadHandlerDeps, ctx: ReadRouteCtx,): Promise<Response> {
  const { database, config, regexTransforms, } = deps;
  // Guest-open read: public chats admit the synthetic guest tier.
  const auth = requestAuth(ctx,);
  const { id: chatId, } = ctx.params as { id: string };

  return listChatMessagesPage({
    database,
    config,
    userId: auth.userId,
    userRole: auth.userRole,
    chatId,
    query: ctx.query as MessageListQuery,
    request: ctx.request as Request,
    translator: auth.t as ((key: string,) => string) | undefined,
    regexTransforms,
  },);
}

export async function getMessageHandler(deps: ReadHandlerDeps, ctx: ReadRouteCtx,): Promise<Response> {
  const { database, regexTransforms, } = deps;
  // Guest-open read (single message; public-chat branch inside).
  const auth = requestAuth(ctx,);
  const id = (ctx.params as { id: string }).id;

  const msgResult = await getMessageWithAccess(
    database,
    id,
    auth.userId,
    auth.userRole,
  );

  if (isServiceError(msgResult,)) { return serviceErrorToResponse(msgResult,); }
  const message = msgResult;

  const spoilerScope = await resolveReadSpoilerScope(
    database,
    message.chat_id as string,
    requestSpoilerFree(ctx.query,),
  );

  if (!isMessageInScope(spoilerScope, id,)) { return spoilerHiddenResponse(); }

  const attachments = await enrichAttachments(database, message.attachments as string | null,);
  const toolCalls = parseToolCalls(message.tool_calls as string | null,);
  const singleRow = message as { content_type?: string; metadata?: string | null };
  const toolMeta = singleRow.content_type === "tool_result"
    ? parseToolResultMeta(singleRow.metadata ?? null,)
    : null;

  let content: string;
  try {
    // BUG-regex-transform-runs-at-store-time-not-render-time: render-time transforms.
    content = await resolveMessageContentForRender(database, message as any, regexTransforms,);
  } catch {
    content = "[Encrypted — unable to decrypt]";
  }

  // Markdown negotiation: same access/render pipeline, markdown body.
  const formatParam = (ctx.query as { format?: string } | undefined)?.format;

  if (wantsMarkdown(ctx.request as Request, formatParam,)) {
    const row = message as Record<string, unknown>;

    const mdMessage: MessageData = {
      id: String(row.id ?? "",),
      content,
      role: String(row.role ?? "",),
      created_at: String(row.created_at ?? "",),
      display_name: typeof row.display_name === "string" ? row.display_name : null,
      model_id: null,
      token_count_total: null,
    };

    return markdownResponse(formatMessagesMarkdown([mdMessage,],), { request: ctx.request as Request, },);
  }

  return jsonResponse({
    ...message,
    content,
    attachments,
    tool_calls: toolCalls,
    tool_name: toolMeta?.toolName ?? null,
    tool_error: toolMeta?.toolError ?? false,
  },);
}

export type { ReadHandlerDeps, } from "./read-handler-shared";

  getMessageVariantHandler,

  getMessageVariantsHandler,

  MessageVariantPatchBody,

  patchMessageVariantHandler,

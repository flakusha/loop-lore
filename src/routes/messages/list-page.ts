// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// src/routes/messages/list-page.ts — the GET /chats/:id/messages handler body
// as a callable service.
//
// Extracted verbatim from `read.ts` (pure refactor, no behavior change) so the
// HTTP route and the loop-lore-facade `chat.history` op share ONE pipeline:
// access check -> listMessages -> enrichment -> avatar resolution -> read-time
// translation negotiation -> jsonPaginated envelope.
import type { Kysely, } from "kysely";
import { attachMessageAvatars, } from "../../characters/services/wardrobe/message-avatar";
import { checkChatAccess, listMessages, } from "../../chat/service";
import { attachVnCast, } from "../../chat/vn-cast-projection";
import type { Config, RegexTransform, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { getChildLogger, } from "../../logger";
import { detectLocale, } from "../../middleware/i18n";
import { globalScoresForModels, } from "../../models/global-score";
import { notFound, } from "../../validation/middleware";
import { formatMessagesMarkdown, } from "../chat-export/format";
import type { MessageData, } from "../chat-export/types";
import { jsonPaginated, } from "../http-utils";
import { markdownResponse, wantsMarkdown, } from "../http-utils/markdown-negotiation";
import { enrichMessageForList, } from "./helpers";
import { attachRequestedTranslations, } from "./list-translations";

/** Shape of the `GET /chats/:id/messages` query string (MessagesQuery). */
export interface MessageListQuery {
  page?: number;
  pageSize?: number;
  parentId?: string;
  translateLocale?: string;
  /** Explicit representation selector (`?format=markdown`); beats Accept. */
  format?: string;
  /** Explicit spoiler-free branch scoping (XG-36); default off. */
  spoilerFree?: boolean;
}

/** Everything the list pipeline needs; identity arrives pre-extracted. */
export interface ListChatMessagesParams {
  database: Kysely<DB>;
  config: Config;
  userId: string | null;
  userRole: string | null;
  chatId: string;
  query: MessageListQuery;
  request: Request;
  /** Optional i18n translator; absent falls back to the plain-English message. */
  translator?: ((key: string,) => string) | undefined;
  /** Precomputed regex transforms (shared per-route array — see read.ts). */
  regexTransforms: ReadonlyArray<RegexTransform>;
}

/**
 * List one page of a chat's messages, enriched for rendering.
 *
 * Guest-open read: public chats admit the synthetic guest tier (the access
 * check's public branch decides). A wardrobe/translation failure never costs
 * the reader their message page — the per-concern boundaries below hold that
 * line (TASK-chat-avatar-resolver-outfit-aware, FEAT-language-selection-three-level).
 * @param params - database/config handle, identity, chat id, query, request
 * @returns the jsonPaginated envelope Response the route returns verbatim
 */
export async function listChatMessagesPage(
  params: ListChatMessagesParams,
): Promise<Response> {
  const { database, userId, userRole, chatId, query, request, translator, regexTransforms, } = params;

  const access = await checkChatAccess(database, chatId, userId, userRole,);
  if (!access.ok) {
    return notFound(translator?.("messages.chatNotFound",) ?? "Chat not found",);
  }

  const page = Math.max(1, Math.floor(query.page ?? 1,),);
  const pageSize = Math.min(Math.max(1, Math.floor(query.pageSize ?? 20,),), 200,);

  const { data: messages, total, } = await listMessages(database, {
    chatId,
    page,
    pageSize,
    parentId: query.parentId,
    spoilerFree: query.spoilerFree,
  },);

  const enrichResults = await Promise.allSettled(
    messages.map((m,) => enrichMessageForList(database, m as never, regexTransforms,)),
  );

  const enriched: Record<string, unknown>[] = [];
  for (const r of enrichResults) {
    if (r.status === "fulfilled") { enriched.push(r.value,); }
  }

  // TASK-chat-avatar-resolver-outfit-aware: resolve each message's avatar
  // server-side through the single wardrobe ladder owner, so the header
  // outfit switcher reaches the render path. A row whose actor resolves
  // no outfit keeps its field absent and renders exactly as before.
  // Belt-and-braces: the resolver already swallows per-row failures, but
  // the endpoint contract is that a wardrobe problem must never cost the
  // reader their message page, so the boundary holds the line too.
  try {
    await attachMessageAvatars({ database, chatId, messages: enriched, },);
  } catch (error) {
    getChildLogger("routes.messages.read",)?.error(
      "Failed to attach message avatars",
      error instanceof Error ? error : undefined,
      { chatId, },
    );
  }

  // VN cast: only chat participants named in gm_config.cast are projected.
  // attachVnCast degrades to no field on any failure, so the client keeps its
  // single-speaker fallback and a stale cast member never breaks the page.
  await attachVnCast({ database, chatId, messages: enriched, },);

  // Reuse the admin providers' global-score lookup so a board verdict is
  // reachable on assistant messages too. A lookup failure leaves scores
  // absent; it never costs the reader their message page.
  try {
    const modelIds = [
      ...new Set(
        enriched
          .map((row,) => row.model_id)
          .filter((id,): id is string => typeof id === "string" && id !== ""),
      ),
    ];

    if (modelIds.length > 0) {
      const scores = await globalScoresForModels(database, modelIds,);
      for (const row of enriched) {
        if (typeof row.model_id === "string") { row.globalScore = scores.get(row.model_id,) ?? null; }
      }
    }
  } catch (error) {
    getChildLogger("routes.messages.read",)?.error(
      "Failed to attach model ranking scores",
      error instanceof Error ? error : undefined,
      { chatId, },
    );
  }

  // Read-time translation negotiation (FEAT-language-selection-three-level):
  // opt-in `?translateLocale=<locale|auto>` attaches the matching
  // message_translations row per message (ONE inArray select). Default
  // payloads (no param) are unchanged, and a negotiation failure never
  // costs the reader their message page.
  await attachRequestedTranslations(database, enriched, {
    chatId,
    userId: userId ?? "",
    uiLocale: detectLocale(request,),
    requestedLocale: query.translateLocale,
  },);

  // Markdown negotiation: same access/enrichment pipeline, markdown
  // serialization of the returned page (export formatter body). The
  // facade chat.history op shares this service; its requests carry no
  // markdown Accept/format, so its JSON envelope is unchanged.
  if (wantsMarkdown(request, query.format,)) {
    const mdMessages: MessageData[] = enriched.map((row,) => ({
      id: String(row.id ?? "",),
      content: String(row.content ?? "",),
      role: String(row.role ?? "",),
      created_at: String(row.created_at ?? "",),
      display_name: typeof row.display_name === "string" ? row.display_name : null,
      model_id: null,
      token_count_total: null,
    }));

    return markdownResponse(formatMessagesMarkdown(mdMessages,), { request, },);
  }

  return jsonPaginated({ data: enriched, total, page, pageSize, },);
}

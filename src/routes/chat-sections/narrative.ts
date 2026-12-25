// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { getConfigValue, } from "../../admin/config";
import {
  type ContentEncoding,
  MessageContentFormat,
  MessageContentType,
  MessageRole,
  MessageStatus,
  MessageVisibility,
} from "../../db/enums";
import { applyProfanityWritePolicy, } from "../../profanity/write-policy";
import { uid, } from "../../utils";
import { notFound, } from "../../validation/middleware";
import { ErrorResponse, } from "../../validation/schemas";
import { jsonResponse, } from "../http-utils";
import { enforceAgeGate, enforceNsfwConsentGate, } from "../messages/guards";
import { prepareContentStorage, } from "../messages/post";
import { requireChatAccess, } from "./access";
import { type HandlerOpts, } from "./types";

/**
 * Narrative message insertion for the section-transfer flow (Phase 4).
 *
 * A transfer can carry optional narrative text ("the party rides north…").
 * This endpoint inserts it as a `system`-role narration message bound to the
 * destination section, deliberately skipping the generic message-create side
 * effects (slash commands, auto-rename, scene transitions, auto-reply) — a
 * narrative is authorial flourish, not a user turn, so nothing else may react
 * to it. The profanity policy still applies (censor + hide), so narration is
 * moderated exactly like a direct or forwarded message.
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { sections: { ...; }; }; }; }; }, { ...; }, { ...; }>}
 */
export function narrativeRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;

  return (
    new Elysia({ name: "chat-sections-narrative", },)
      .post(
        `${prefix}/chats/:id/sections/:sectionId/narrative`,
        async (ctx,) => {
          const access = await requireChatAccess(ctx, database,);
          if (access instanceof Response) { return access; }
          const { userId, chatId, } = access;
          const sectionId = ctx.params.sectionId as string;

          const section = await database
            .selectFrom("chat_sections",)
            .select("id",)
            .where("id", "=", sectionId,)
            .where("chat_id", "=", chatId,)
            .executeTakeFirst();

          if (!section) { return notFound("Section not found in this chat",); }

          const ageRejection = await enforceAgeGate(database, userId,);
          if (ageRejection) { return ageRejection; }

          const consentRejection = await enforceNsfwConsentGate({
            database,
            config,
            userId,
            chatId,
            actorId: userId,
            surface: "send",
          },);

          if (consentRejection) { return consentRejection; }

          const body = ctx.body as { text: string };
          const profanityEnabled = (await getConfigValue(database, "profanity_filter",)) === "true";
          const policy = applyProfanityWritePolicy(profanityEnabled, body.text,);
          const content = policy.text;

          const { storedContent, contentEncoding, storedKeyId, storedPlaintext, } = await prepareContentStorage(
            database,
            config,
            chatId,
            userId,
            content,
          );

          const id = uid();
          await database
            .insertInto("messages",)
            .values({
              id,
              chat_id: chatId,
              actor_id: userId,
              parent_id: null,
              role: MessageRole.System,
              content: storedContent,
              key_id: storedKeyId,
              content_plaintext: storedPlaintext,
              content_type: MessageContentType.Narration,
              content_format: MessageContentFormat.Markdown,
              content_encoding: contentEncoding as ContentEncoding,
              status: MessageStatus.Confirmed,
              // Same moderation verdict as direct/forwarded messages: with the
              // filter on, profane text is censored AND hidden, not merely
              // asterisked while staying visible.
              visibility: profanityEnabled && policy.hasProfanity
                ? MessageVisibility.HiddenByModerator
                : MessageVisibility.Visible,
              idempotency_key: null,
              swipe_index: null,
              section_id: sectionId,
            },)
            .execute();

          return jsonResponse({ ok: true, id, section_id: sectionId, },);
        },
        {
          params: t.Object({ id: t.String(), sectionId: t.String(), },),
          body: t.Object({ text: t.String({ minLength: 1, },), },),
          response: {
            200: t.Object({ ok: t.Boolean(), id: t.String(), section_id: t.String(), },),
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
          detail: {
            summary: "Insert a narrative message for a section",
            description: "Adds a system-role narration message bound to the section (transfer flourish).",
            tags: ["Chats", "Sections",],
          },
        },
      )
  );
}

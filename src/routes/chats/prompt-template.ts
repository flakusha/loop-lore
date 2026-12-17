// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, } from "elysia";
import { effectiveAuthorNote, } from "../../assistant/prompt/sections/author-note";
import { checkChatAccess, getChat, } from "../../chat/service";
import { resolveSystemPrompt, } from "../../prompts";
import { jsonParseOr, } from "../../utils";
import { ChatIdParams, } from "../../validation/schemas";
import {
  jsonResponse,
  notFoundResponse as notFound,
  requireUserId,
} from "../http-utils";
import type { HandlerOpts, } from "./types";

/**
 * Prompt-template routes — resolve the effective system prompt for a chat.
 *
 * `GET /api/v1/chats/:id/prompt-template` resolves the prompt from the primary
 * character's system prompt (or the registry default), determining its purpose
 * from chat mode + assistant role.
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { "prompt-template": { ...; }; }; }; }; }, { ...; }, { ...; }>}
 */
export function promptTemplateRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;

  return new Elysia({ name: "chats-prompt-template", },)
    .get(
      `${prefix}/chats/:id/prompt-template`,
      async (ctx: any,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        const userRole = ctx.userRole as string | null;
        const id = (ctx.params as { id: string }).id;

        const access = await checkChatAccess(database, id, userId, userRole,);
        if (!access.ok) { return notFound(access.error.message,); }

        const result = await getChat(database, id,);
        if (!result) { return notFound("Chat not found",); }

        const chat = result.chat;
        const mode = (chat.mode as string) ?? "story";
        const gmConfig = chat.gm_config
          ? jsonParseOr<Record<string, unknown>>(chat.gm_config as string, {},)
          : {};

        // Determine the prompt purpose from chat mode + assistant role
        const assistantRole = gmConfig.assistantRole as string | undefined;
        let purpose = "chat";
        if (mode === "story") {
          purpose = assistantRole === "gm" ? "gm" : "chat";
        }

        // Find the primary character's prompt fields. chat_participants has no
        // actor_type column, so use getChat's resolved characterId (first
        // non-user participant by join order).
        let characterPrompt: string | null = null;
        let characterName: string | null = null;
        let characterPostHistory: string | null = null;
        if (result.characterId) {
          const actor = await database
            .selectFrom("actors",)
            .select(["system_prompt", "display_name", "post_history_instructions",],)
            .where("id", "=", result.characterId,)
            .executeTakeFirst();

          if (actor) {
            characterPrompt = actor.system_prompt ?? null;
            characterName = actor.display_name ?? null;
            characterPostHistory = actor.post_history_instructions ?? null;
          }
        }

        // Resolve: character prompt > config override > registry default
        const registryDefault = resolveSystemPrompt(config.templates?.llm, purpose,);
        const prompt = characterPrompt || registryDefault;
        const source = characterPrompt ? "character" : "registry";

        const authorNoteOverride = (chat as { author_note?: string | null }).author_note ?? null;
        const authorNote = effectiveAuthorNote({
          chat: { author_note: authorNoteOverride, },
          actor: { post_history_instructions: characterPostHistory, },
        },);

        return jsonResponse({
          purpose,
          prompt,
          source,
          characterName,
          registryDefault,
          override: (chat as { prompt_override?: string | null }).prompt_override ?? null,
          usingOverride: Boolean((chat as { prompt_override?: string | null }).prompt_override,),
          authorNoteOverride,
          authorNoteDefault: characterPostHistory,
          authorNote,
        },);
      },
      { params: ChatIdParams, },
    );
}

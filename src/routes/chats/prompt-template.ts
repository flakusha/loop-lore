// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { effectiveAuthorNote, } from "../../assistant/prompt/sections/author-note";
import { resolveSystemPromptSource, } from "../../assistant/prompt/sections/system";
import { checkChatAccess, getChat, } from "../../chat/service";
import { resolveSystemPrompt, } from "../../prompts";
import { jsonParseOr, } from "../../utils";
import { ChatIdParams, ErrorResponse, } from "../../validation/schemas";
import {
  jsonResponse,
  notFoundResponse as notFound,
  requireUserId,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { HandlerOpts, } from "./types";

/**
 * Prompt-template routes — resolve the effective system prompt for a chat.
 *
 * `GET /api/v1/chats/:id/prompt-template` resolves the effective system prompt
 * with production precedence (chat override > world override > character
 * prompt > registry default), determining its purpose from chat mode +
 * assistant role. It reuses the `system` prompt section's resolver so the
 * preview cannot drift from assembly.
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { "prompt-template": { ...; }; }; }; }; }, { ...; }, { ...; }>}
 */
export function promptTemplateRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;

  return new Elysia({ name: "chats-prompt-template", },)
    .get(
      `${prefix}/chats/:id/prompt-template`,
      async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
// hint: Logic changed on both sides. Requires understanding intent of each change.
        const userRole = requestAuth(ctx,).userRole;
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
        let characterImportSpec: string | null = null;
        if (result.characterId) {
          const actor = await database
            .selectFrom("actors",)
            .select(["system_prompt", "display_name", "post_history_instructions", "import_spec",],)
            .where("id", "=", result.characterId,)
            .executeTakeFirst();

          if (actor) {
            characterPrompt = actor.system_prompt ?? null;
            characterName = actor.display_name ?? null;
            characterPostHistory = actor.post_history_instructions ?? null;
            characterImportSpec = actor.import_spec ?? null;
          }
        }

        // Per-world character override (untrusted) sits between the chat
        // override and the character contract, exactly as in assembly.
        let worldSystemPromptOverride: string | null = null;
        if (result.characterId && chat.world_id) {
          const setup = await database
            .selectFrom("character_world_setup",)
            .select("system_prompt_override",)
            .where("actor_id", "=", result.characterId,)
            .where("world_id", "=", chat.world_id,)
            .executeTakeFirst();

          worldSystemPromptOverride = setup?.system_prompt_override ?? null;
        }

        // Same precedence as the `system` prompt section: chat override >
        // world override > character prompt > registry default.
        const registryDefault = resolveSystemPrompt(config.templates?.llm, purpose,);
        const resolved = resolveSystemPromptSource({
          chatPromptOverride: chat.prompt_override ?? null,
          worldSystemPromptOverride,
          actorSystemPrompt: characterPrompt,
          actorImportSpec: characterImportSpec,
          systemPromptFallback: registryDefault,
        },);

        const prompt = resolved?.content ?? registryDefault;
        // Keep the preview's historical "character" label for the actor source.
        const source = resolved?.source === "actor" ? "character" : resolved?.source ?? "registry";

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
          promptTemplateId: (chat as { prompt_template_id?: string | null }).prompt_template_id ?? null,
          authorNoteOverride,
          authorNoteDefault: characterPostHistory,
          authorNote,
        },);
      },
      {
        params: ChatIdParams,
        response: {
          200: t.Any(),
          401: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
      },
    );
}

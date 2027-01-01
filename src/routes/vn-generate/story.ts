// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * VN story description generation — helper + POST /api/chats/:id/vn/generate-story.
 *
 * Prompt assembly/provider completion lives in ./shared.ts; this module owns
 * the story prompt and its prose (non-JSON) completion shape.
 */
import { Elysia, t, } from "elysia";
import { ErrorResponse, } from "../../validation/schemas";
import { handleVnGenerateRequest, runVnGeneration, } from "./shared";
import type { GenerateStoryBody, StoryGenerationResult, VnGenerateRouteOpts, } from "./types";

const StoryStyleSchema = t.Optional(t.Union([
  t.Literal("narration",),
  t.Literal("dialogue",),
  t.Literal("action",),
  t.Literal("description",),
],),);

const StoryCharacterIdsSchema = t.Optional(t.Array(t.String(),),);

const StoryBodySchema = t.Object({
  sceneIndex: t.Number(),
  locationId: t.Optional(t.String(),),
  characterIds: StoryCharacterIdsSchema,
  context: t.Optional(t.String(),),
  style: StoryStyleSchema,
  maxTokens: t.Optional(t.Number(),),
},);

/**
 * @param opts
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { ":id": { vn: { "generate-story": { ...; }; }; }; }, { ...; }, { ...; }>}
 */
export function storyRoutes(opts: VnGenerateRouteOpts,) {
  const { database, } = opts;

  return (
    new Elysia({ name: "vn-generate-story", },)
      .post(
        "/:id/vn/generate-story",
        (ctx,) =>
          handleVnGenerateRequest(ctx, opts, async (chatId, userId,) => {
            const body = ctx.body as GenerateStoryBody;
            const styleInstruction = body.style
              ? `\n\nFocus on ${body.style} style writing.`
              : "";

            const contextInstruction = body.context
              ? `\n\nAdditional context: ${body.context}`
              : "";

            const outcome = await runVnGeneration({
              database,
              config: opts.config,
              chatId,
              userId,
              promptUserId: userId,
              promptPurpose: "vn",
              task: "vn-story",
              userContent:
                `Generate a scene description for scene index ${body.sceneIndex}.${styleInstruction}${contextInstruction}\n\nWrite 2-4 paragraphs of atmospheric VN prose.`,
              temperature: 0.8,
              maxTokens: body.maxTokens ?? 500,
            },);

            const result: StoryGenerationResult = {
              content: outcome.content,
              sceneIndex: body.sceneIndex,
              metadata: outcome.metadata,
            };

            return result;
          },),
        {
          body: StoryBodySchema,
          params: t.Object({ id: t.String(), },),
          response: {
            200: t.Object({
              data: t.Object({
                content: t.String(),
                sceneIndex: t.Number(),
                metadata: t.Object({
                  model: t.Optional(t.String(),),
                  provider: t.Optional(t.String(),),
                  tokens: t.Optional(t.Number(),),
                },),
              },),
            },),
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            422: ErrorResponse,
            500: ErrorResponse,
          },
        },
      )
  );
}

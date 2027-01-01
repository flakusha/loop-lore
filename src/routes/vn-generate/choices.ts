// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * VN branching-choice generation — helper + POST /api/chats/:id/vn/generate-choices.
 *
 * Prompt assembly/provider completion lives in ./shared.ts; this module owns
 * the choice prompt, the JSON list field, and persistence to `vn_choices`.
 */
import { Elysia, t, } from "elysia";
import { getLogger, type Logger, } from "../../logger";
import { jsonStringifyOr, uid, } from "../../utils";
import { ErrorResponse, } from "../../validation/schemas";
import { handleVnGenerateRequest, parseVnJsonList, runVnGeneration, } from "./shared";
import type { ChoiceGenerationResult, GenerateChoicesBody, VnGenerateRouteOpts, } from "./types";

/** */
function log(): Logger {
  return getLogger().child({ module: "vn-generate-choices", },);
}

const ChoicesStyleSchema = t.Optional(t.Union([
  t.Literal("free",),
  t.Literal("guided",),
  t.Literal("constrained",),
],),);

const ChoicesBodySchema = t.Object({
  sceneIndex: t.Number(),
  count: t.Optional(t.Number(),),
  context: t.Optional(t.String(),),
  style: ChoicesStyleSchema,
  maxTokens: t.Optional(t.Number(),),
},);

/**
 * @param opts
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { ":id": { vn: { "generate-choices": { ...; }; }; }; }, { ...; }, { ...; }>}
 */
export function choicesRoutes(opts: VnGenerateRouteOpts,) {
  const { database, } = opts;

  return (
    new Elysia({ name: "vn-generate-choices", },)
      .post(
        "/:id/vn/generate-choices",
        (ctx,) =>
          handleVnGenerateRequest(ctx, opts, async (chatId, userId,) => {
            const body = ctx.body as GenerateChoicesBody;
            const choiceCount = body.count ?? 3;
            const styleInstruction = body.style
              ? `\n\nStyle: ${body.style} choices.`
              : "";

            const contextInstruction = body.context
              ? `\n\nContext: ${body.context}`
              : "";

            const outcome = await runVnGeneration({
              database,
              config: opts.config,
              chatId,
              userId,
              promptPurpose: "vnChoices",
              task: "vn-choice",
              userContent:
                `Generate ${choiceCount} branching choices for scene index ${body.sceneIndex}.${styleInstruction}${contextInstruction}\n\nRespond in JSON format:\n{\n  "choices": [\n    {\n      "label": "Choice label (3-8 words)",\n      "description": "Brief outcome description",\n      "consequences": {},\n      "relationship_impact": {},\n      "mood_impact": {}\n    }\n  ]\n}`,
              temperature: 0.9,
              maxTokens: body.maxTokens ?? 800,
            },);

            const result: ChoiceGenerationResult = {
              choices: parseVnJsonList(outcome.content, "choices", choiceCount,),
              sceneIndex: body.sceneIndex,
              metadata: outcome.metadata,
            };

            // Persist every generated choice so the creator-side
            // GET /api/chats/:id/vn-choices?sceneIndex=N can list them.
            // Without this insert, generation produced nothing the UI
            // could ever read (BUG-vn-generate-choices-never-persists-
            // to-vn-choices). Column mapping mirrors src/routes/vn-choices.ts.
            const choices = result.choices ?? [];
            for (const choice of choices) {
              await database
                .insertInto("vn_choices",)
                .values({
                  id: uid(),
                  chat_id: chatId,
                  scene_index: result.sceneIndex ?? body.sceneIndex,
                  label: choice.label ?? "Untitled choice",
                  description: choice.description ?? null,
                  consequences: jsonStringifyOr(choice.consequences ?? {},),
                  relationship_impact: jsonStringifyOr(choice.relationshipImpact ?? {},),
                  mood_impact: jsonStringifyOr(choice.moodImpact ?? {},),
                  unlock_conditions: jsonStringifyOr({},),
                  created_at: new Date().toISOString(),
                },)
                .execute();
            }

            log().info("Persisted generated VN choices", {
              chatId,
              sceneIndex: result.sceneIndex ?? body.sceneIndex,
              count: choices.length,
            },);

            return result;
          },),
        {
          body: ChoicesBodySchema,
          params: t.Object({ id: t.String(), },),
          response: {
            // Untyped on purpose: `choices` items are raw LLM-parsed JSON
            // (parseVnJsonList returns the sliced JSON value with no runtime
            // item validation or normalization). Missing fields are only
            // defaulted inside the persistence loop, not in the response.
            200: t.Any(),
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

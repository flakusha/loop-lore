// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * VN Q&A question generation — helper + POST /api/chats/:id/vn/generate-questions.
 *
 * Prompt assembly/provider completion lives in ./shared.ts; this module owns
 * the question prompt, the JSON list field, and persistence to
 * `vn_questions` before returning so
 * `GET /api/chats/:id/vn-questions?sceneIndex=N` can list them.
 */
import { Elysia, t, } from "elysia";
import { getLogger, type Logger, } from "../../logger";
import { jsonStringifyOr, uid, } from "../../utils";
import { ErrorResponse, } from "../../validation/schemas";
import { handleVnGenerateRequest, parseVnJsonList, runVnGeneration, } from "./shared";
import type {
  GenerateQuestionsBody,
  QuestionGenerationResult,
  VnGenerateRouteOpts,
} from "./types";

/** */
function log(): Logger {
  return getLogger().child({ module: "vn-generate-questions", },);
}

const QuestionsTypeSchema = t.Optional(t.Union([
  t.Literal("lore",),
  t.Literal("relationship",),
  t.Literal("combat",),
  t.Literal("exploration",),
  t.Literal("social",),
],),);

const QuestionsBodySchema = t.Object({
  sceneIndex: t.Number(),
  count: t.Optional(t.Number(),),
  context: t.Optional(t.String(),),
  questionType: QuestionsTypeSchema,
  maxTokens: t.Optional(t.Number(),),
},);

/**
 * @param opts
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { ":id": { vn: { "generate-questions": { ...; }; }; }; }, { ...; }, { ...; }>}
 */
export function questionsRoutes(opts: VnGenerateRouteOpts,) {
  const { database, } = opts;

  return (
    new Elysia({ name: "vn-generate-questions", },)
      .post(
        "/:id/vn/generate-questions",
        (ctx,) =>
          handleVnGenerateRequest(
            ctx,
            opts,
            async (chatId, userId,) => {
              const body = ctx.body as GenerateQuestionsBody;
              const questionCount = body.count ?? 2;
              const typeInstruction = body.questionType
                ? `\n\nQuestion type: ${body.questionType}.`
                : "";

              const contextInstruction = body.context
                ? `\n\nContext: ${body.context}`
                : "";

              const outcome = await runVnGeneration({
                database,
                config: opts.config,
                chatId,
                userId,
                promptUserId: userId,
                promptPurpose: "vnQuestions",
                task: "vn-question",
                userContent:
                  `Generate ${questionCount} in-character question(s) a character may ask the player at scene index ${body.sceneIndex}.${typeInstruction}${contextInstruction}\n\nRespond in JSON format:\n{\n  "questions": [\n    {\n      "question_type": "lore",\n      "question_text": "The question as spoken",\n      "options": [\n        { "text": "Answer text", "emotion_modifier": 0, "relationship_modifier": 0 }\n      ],\n      "consequences": {},\n      "relationship_impact": {},\n      "mood_impact": {}\n    }\n  ]\n}`,
                temperature: 0.9,
                maxTokens: body.maxTokens ?? 800,
              },);

              const result: QuestionGenerationResult = {
                questions: parseVnJsonList(outcome.content, "questions", questionCount,),
                sceneIndex: body.sceneIndex,
                metadata: outcome.metadata,
              };

              // Persist every generated question so the FE's
              // GET /api/chats/:id/vn-questions?sceneIndex=N can list it. Option
              // ids are assigned here — the LLM does not mint stable ids, and
              // provenance is authoritative here too: a generated option is
              // stamped "generated" so the LLM cannot forge the player-typed
              // "custom" marker (set only by the answer service).
              const questions = result.questions ?? [];
              for (const question of questions) {
                const options = (question.options ?? []).map((option,) => ({
                  ...option,
                  id: uid(),
                  provenance: "generated" as const,
                }));

                await database
                  .insertInto("vn_questions",)
                  .values({
                    id: uid(),
                    chat_id: chatId,
                    scene_index: result.sceneIndex ?? body.sceneIndex,
                    question_type: question.questionType ?? body.questionType ?? "lore",
                    question_text: question.questionText ?? "Untitled question",
                    speaker_id: question.speakerId ?? null,
                    options: jsonStringifyOr(options, "[]",),
                    next_scene_id: question.nextSceneId ?? null,
                    consequences: jsonStringifyOr(question.consequences ?? {},),
                    relationship_impact: jsonStringifyOr(question.relationshipImpact ?? {},),
                    mood_impact: jsonStringifyOr(question.moodImpact ?? {},),
                    created_at: new Date().toISOString(),
                  },)
                  .execute();
              }

              log().info("Persisted generated VN questions", {
                chatId,
                sceneIndex: result.sceneIndex ?? body.sceneIndex,
                count: questions.length,
              },);

              return result;
            },
            (error, chatId,) => {
              // Logged, not swallowed: a mid-loop insertInto failure leaves earlier
              // questions committed, and a bare 500 gives no way to tell that apart
              // from "generation produced nothing".
              log().error(
                "vn question generation failed",
                error instanceof Error ? error : new Error(String(error,),),
                {
                  chatId,
                },
              );
            },
          ),
        {
          body: QuestionsBodySchema,
          params: t.Object({ id: t.String(), },),
          response: {
            // Untyped on purpose: `questions` items are raw LLM-parsed JSON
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

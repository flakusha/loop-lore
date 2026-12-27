// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * VN question card routes (Q&A interaction loop).
 *
 * GET  /api/chats/:id/vn-questions?sceneIndex=N        — list available questions
 * POST /api/chats/:id/vn-questions/:questionId/answer   — record an answer
 *
 * Mirrors chats/vn-choices.ts: same auth/access pattern, same
 * serviceErrorToResponse mapping so not_found/forbidden stay distinct.
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { checkChatAccess, } from "../../chat/service";
import { answerVnQuestion, dismissVnQuestion, listVnQuestions, } from "../../chat/service/vn-questions";
import type { DB, } from "../../db/schema";
import { ErrorResponse, } from "../../validation/schemas";
import { checkChatMembership, } from "../chat-membership-guard";
import { HttpStatus, jsonError, jsonResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { serviceErrorToResponse, } from "../messages/helpers";
import { statusFor, } from "./branch-shared";
import type { HandlerOpts, } from "./types";

export type VnCtx = {
  request: Request;
  params: unknown;
  query: unknown;
  body: unknown;
  userRole?: string | null;
};

/** Outcome of {@link guardVnChat}: identity + chat id, or the response to return. */
export type VnGuardResult =
  | { ok: true; userId: string; chatId: string }
  | { ok: false; response: Response };

/**
 * Auth + IDOR guard shared by every VN choice/question handler (hosted
 * here, imported by vn-choices.ts): resolve the caller, then verify chat
 * access before any body/query is trusted. Same `requireUserId`
 * short-circuit and `serviceErrorToResponse` mapping as the inline blocks
 * this replaces.
 * @param database
 * @param ctx
 * @param mode `"read"` (default) allows public-chat readers; `"write"`
 *   additionally requires owner/participant/admin membership so a public-chat
 *   stranger cannot mutate VN state.
 * @returns the caller/chat id, or the short-circuit response to return
 */
export async function guardVnChat(
  database: Kysely<DB>,
  ctx: VnCtx,
  mode: "read" | "write" = "read",
): Promise<VnGuardResult> {
  const userId = requireUserId(ctx,);
  if (typeof userId !== "string") { return { ok: false, response: userId, }; }

  const chatId = (ctx.params as { id: string }).id;
// hint: Logic changed on both sides. Requires understanding intent of each change.
  const userRole = requestAuth(ctx,).userRole;
  const access = await checkChatAccess(database, chatId, userId, userRole,);
  if (!access.ok) {
    return { ok: false, response: serviceErrorToResponse(access.error,), };
  }

  if (mode === "write") {
    const membership = await checkChatMembership(database, chatId, userId, userRole,);
    if (!membership.ok) {
      return { ok: false, response: serviceErrorToResponse(membership.error,), };
    }
  }

  return { ok: true, userId, chatId, };
}

/**
 * Parse and validate the `sceneIndex` list query shared by the VN list
 * handlers: a non-negative integer, else the same 400 as before.
 * @param ctx
 * @returns the parsed index, or the 400 response to return
 */
export function parseVnSceneIndex(
  ctx: VnCtx,
): { ok: true; sceneIndex: number } | { ok: false; response: Response } {
  const sceneIndex = Number((ctx.query as { sceneIndex?: unknown }).sceneIndex,);

  if (!Number.isInteger(sceneIndex,) || sceneIndex < 0) {
    return {
      ok: false,
      response: jsonError("sceneIndex must be a non-negative integer", HttpStatus.BadRequest,),
    };
  }

  return { ok: true, sceneIndex, };
}

const tChatIdParams = t.Object({ id: t.String(), },);
const tAnswerParams = t.Object({ id: t.String(), questionId: t.String(), },);
const AnswerBodySchema = t.Object({
  optionId: t.Optional(t.String(),),
  freeText: t.Optional(t.String(),),
},);

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { "vn-questions": { ...; }; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function vnQuestionRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "vn-question", },)
      .get(
        `${prefix}/chats/:id/vn-questions`,
        handleListVnQuestions(database,),
        {
          params: tChatIdParams,
          response: {
            200: t.Object({ questions: t.Array(t.Unknown(),), },),
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
      .post(
        `${prefix}/chats/:id/vn-questions/:questionId/answer`,
        handleAnswerVnQuestion(database,),
        {
          params: tAnswerParams,
          body: AnswerBodySchema,
          response: {
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
      .post(
        `${prefix}/chats/:id/vn-questions/:questionId/dismiss`,
        handleDismissVnQuestion(database,),
        {
          params: tAnswerParams,
          response: {
            200: t.Object({ dismissed: t.String(), },),
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
  );
}

/**
 * @param database
 */
function handleListVnQuestions(database: Kysely<DB>,) {
  return async (ctx: VnCtx,) => {
    const guard = await guardVnChat(database, ctx,);
    if (!guard.ok) { return guard.response; }
    const { chatId, } = guard;

    const parsed = parseVnSceneIndex(ctx,);
    if (!parsed.ok) { return parsed.response; }
    const { sceneIndex, } = parsed;

    const result = await listVnQuestions(database, { chatId, sceneIndex, },);

    if ("code" in result) {
      return jsonError(result.message, statusFor(result.code,), result.code as never,);
    }

    return jsonResponse({ questions: result.questions, },);
  };
}

/**
 * @param database
 */
function handleAnswerVnQuestion(database: Kysely<DB>,) {
  return async (ctx: VnCtx,) => {
    const guard = await guardVnChat(database, ctx, "write",);
    if (!guard.ok) { return guard.response; }
    const { userId, chatId, } = guard;

    const questionId = (ctx.params as { questionId?: string }).questionId;
    const body = ctx.body as { optionId?: unknown; freeText?: unknown };
    const optionId = typeof body.optionId === "string" ? body.optionId : "";
    const freeText = typeof body.freeText === "string" ? body.freeText : undefined;

    if (!questionId || (!optionId && freeText === undefined)) {
      return jsonError("optionId or freeText is required", HttpStatus.BadRequest,);
    }

    const result = await answerVnQuestion(database, { chatId, questionId, optionId, freeText, actingUserId: userId, },);

    if ("code" in result) {
      return jsonError(result.message, statusFor(result.code,), result.code as never,);
    }

    return jsonResponse({
      question: result.question,
      option: result.option,
      nextSceneId: result.nextSceneId,
      locationId: result.locationId,
      relationshipImpact: result.relationshipImpact,
      moodImpact: result.moodImpact,
      appliedAt: result.appliedAt,
    },);
  };
}

/**
 * Skip a pending question without answering it. Reopens free sending.
 * @param database
 */
function handleDismissVnQuestion(database: Kysely<DB>,) {
  return async (ctx: VnCtx,) => {
    // IDOR guard (in guardVnChat): a question from another chat reads as
    // not_found rather than being dismissable cross-chat.
    const guard = await guardVnChat(database, ctx, "write",);
    if (!guard.ok) { return guard.response; }
    const { chatId, } = guard;

    const questionId = (ctx.params as { questionId?: string }).questionId;
    if (!questionId) {
      return jsonError("questionId is required", HttpStatus.BadRequest,);
    }

    const result = await dismissVnQuestion(database, { chatId, questionId, },);
    if ("code" in result) {
      return jsonError(result.message, HttpStatus.NotFound, result.code as never,);
    }

    return jsonResponse({ dismissed: result.questionId, },);
  };
}

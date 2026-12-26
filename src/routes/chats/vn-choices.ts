// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * VN choice card routes (C7 Phase 4).
 *
 * GET  /api/chats/:id/vn-choices?sceneIndex=N  — list available choices
 * POST /api/chats/:id/vn-choices/custom        — submit a typed action
 * POST /api/chats/:id/vn-choices/:choiceId/select — select a choice
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { dismissVnChoice, listVnChoices, selectVnChoice, } from "../../chat/service/vn-choices";
import { createCustomVnChoice, } from "../../chat/service/vn-choices-custom";
import type { DB, } from "../../db/schema";
import { ErrorResponse, } from "../../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { statusFor, } from "./branch-shared";
import type { HandlerOpts, } from "./types";

import { guardVnChat, parseVnSceneIndex, type VnCtx, } from "./vn-questions";

const tChatIdParams = t.Object({ id: t.String(), },);
const tChoiceIdParams = t.Object({ id: t.String(), choiceId: t.String(), },);
const CustomChoiceBodySchema = t.Object({
  /** The player's typed action; capped/trimmed by the service. */
  freeText: t.String(),
  /** Scene the typed action belongs to. */
  sceneIndex: t.Number(),
},);

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { "vn-choices": { ...; }; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function vnChoiceRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "vn-choice", },)
      .get(
        `${prefix}/chats/:id/vn-choices`,
        handleListVnChoices(database,),
        {
          params: tChatIdParams,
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
        `${prefix}/chats/:id/vn-choices/:choiceId/select`,
        handleSelectVnChoice(database,),
        {
          params: tChoiceIdParams,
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
        `${prefix}/chats/:id/vn-choices/custom`,
        handleCreateCustomChoice(database,),
        {
          params: tChatIdParams,
          body: CustomChoiceBodySchema,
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
        `${prefix}/chats/:id/vn-choices/:choiceId/dismiss`,
        handleDismissVnChoice(database,),
        {
          params: tChoiceIdParams,
          response: {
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
 * Skip a pending choice without picking one. Reopens free sending.
 * @param database
 */
function handleDismissVnChoice(database: Kysely<DB>,) {
  return async (ctx: VnCtx,) => {
    // IDOR guard (in guardVnChat): a choice from another chat reads as
    // not_found rather than being dismissable cross-chat.
    const guard = await guardVnChat(database, ctx, "write",);
    if (!guard.ok) { return guard.response; }
    const { chatId, } = guard;

    const choiceId = (ctx.params as { choiceId?: string }).choiceId;
    if (!choiceId) {
      return jsonError("choiceId is required", HttpStatus.BadRequest,);
    }

    const result = await dismissVnChoice(database, { chatId, choiceId, },);
    if ("code" in result) {
      return jsonError(result.message, HttpStatus.NotFound, result.code as never,);
    }

    return jsonResponse({ dismissed: result.choiceId, },);
  };
}

/**
 * Submit a typed action as the player's decision: creates a custom
 * `vn_choices` row, then selects it through the same single-shot path a card
 * click uses, so the response contract matches /select exactly.
 * @param database
 */
function handleCreateCustomChoice(database: Kysely<DB>,) {
  return async (ctx: VnCtx,) => {
    const guard = await guardVnChat(database, ctx, "write",);
    if (!guard.ok) { return guard.response; }
    const { userId, chatId, } = guard;

    const body = ctx.body as { freeText?: unknown; sceneIndex?: unknown };

    const created = await createCustomVnChoice(database, {
      chatId,
      sceneIndex: Number(body.sceneIndex,),
      freeText: body.freeText,
    },);

    if ("code" in created) {
      return jsonError(created.message, HttpStatus.BadRequest, created.code as never,);
    }

    // The typed action IS the player's decision: select it through the
    // standard path so history, impacts and the decision gate stay uniform.
    const result = await selectVnChoice(database, {
      chatId,
      choiceId: created.choice.id,
      actingUserId: userId,
    },);

    if ("code" in result) {
      return jsonError(result.message, statusFor(result.code,), result.code as never,);
    }

    return jsonResponse({
      choice: result.choice,
      locationId: result.locationId,
      appliedAt: result.appliedAt,
      dismissedSiblings: result.dismissedSiblings,
    },);
  };
}

/**
 * @param database
 */
function handleListVnChoices(database: Kysely<DB>,) {
  return async (ctx: VnCtx,) => {
    const guard = await guardVnChat(database, ctx,);
    if (!guard.ok) { return guard.response; }
    const { chatId, } = guard;

    const parsed = parseVnSceneIndex(ctx,);
    if (!parsed.ok) { return parsed.response; }
    const { sceneIndex, } = parsed;

    const result = await listVnChoices(database, { chatId, sceneIndex, },);

    if ("code" in result) {
      return jsonError(result.message, statusFor(result.code,), result.code as never,);
    }

    return jsonResponse({ choices: result.choices, },);
  };
}

/**
 * @param database
 */
function handleSelectVnChoice(database: Kysely<DB>,) {
  return async (ctx: VnCtx,) => {
    const guard = await guardVnChat(database, ctx, "write",);
    if (!guard.ok) { return guard.response; }
    const { userId, chatId, } = guard;

    const choiceId = (ctx.params as { choiceId?: string }).choiceId;

    if (!choiceId) {
      return jsonError("choiceId is required", HttpStatus.BadRequest,);
    }

    const result = await selectVnChoice(database, { chatId, choiceId, actingUserId: userId, },);

    if ("code" in result) {
      return jsonError(result.message, statusFor(result.code,), result.code as never,);
    }

    return jsonResponse({
      choice: result.choice,
      locationId: result.locationId,
      appliedAt: result.appliedAt,
      dismissedSiblings: result.dismissedSiblings,
    },);
  };
}

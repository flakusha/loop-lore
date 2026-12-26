// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * pending-message.ts — inline-answer transport for a parked ask_user question.
 * GET /chats/:id/pending-message — current state.
 * POST /chats/:id/pending-message/answer — answer, resume generation.
 * DELETE /chats/:id/pending-message — dismiss the parked question.
 *
 * The steer returned by `answer()` is injected into the shipped send pipeline
 * (`sendUserMessage` → `maybeAutoReply`); no second generation path is added.
 */
import { type Context, Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { checkChatAccess, } from "../../chat/service";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { type AskUserContract, askUserContract, } from "../../generation/ask-user";
import { deletePendingMessage, } from "../../generation/pending-message-store";
import { publishPendingMessageChanges, } from "../../integrations/harness/pending-message-sse";
import { getLogger, } from "../../logger";
import { ErrorResponse, } from "../../validation/schemas";
import { checkChatMembership, } from "../chat-membership-guard";
import { HttpStatus, jsonError, jsonResponse, requireUserId, } from "../http-utils";
import { serviceErrorToResponse, } from "../messages/helpers";
import { sendUserMessage, } from "../messages/send-message";
import type { HandlerOpts, } from "./types";

/** Server-minted identity on a typed Elysia context — never read from the body. */
interface PendingMessageCtx extends Context {
  userId?: string | null;
  userRole?: string | null;
  requestId?: string;
}

/** Route options plus narrow test seams (no module mocks, no second contract). */
export interface PendingMessageOpts extends HandlerOpts {
  config: Config;
  contract?: AskUserContract;
  publish?: (contract: AskUserContract,) => number;
  send?: typeof sendUserMessage;
}

const ChatParams = t.Object({ id: t.String({ minLength: 1, },), },);
const AnswerBody = t.Object({ answer: t.String({ minLength: 1, maxLength: 4096, },), },);
const PendingMessageStateResponse = t.Object({
  chatId: t.String(),
  pending: t.Union([
    t.Object({
      askId: t.String(),
      question: t.String(),
      createdAt: t.String(),
    },),
    t.Null(),
  ],),
},);

type Authorized = { userId: string } | { error: Response };

/** Authenticate + verify chat access before touching the pending map. */
async function authorize(
  ctx: PendingMessageCtx,
  chatId: string,
  database: Kysely<DB>,
  mode: "read" | "write" = "read",
): Promise<Authorized> {
  const userId = requireUserId(ctx,);
  if (typeof userId !== "string") { return { error: userId, }; }
  const userRole = ctx.userRole ?? null;
  const access = await checkChatAccess(database, chatId, userId, userRole,);

  if (!access.ok) { return { error: serviceErrorToResponse(access.error,), }; }

  if (mode === "write") {
    const membership = await checkChatMembership(database, chatId, userId, userRole,);
    if (!membership.ok) { return { error: serviceErrorToResponse(membership.error,), }; }
  }

  return { userId, };
}

/**
 * Mount the pending-message read/answer/dismiss surface.
 * @param opts - database/config plus injectable seams for deterministic tests
 * @param prefix - API prefix (`/api/v1` in the shipped surface)
 * @returns the Elysia plugin
 */
export function pendingMessageRoutes(opts: PendingMessageOpts, prefix = "/api",) {
  const { database, config, } = opts;
  const contract = opts.contract ?? askUserContract;
  const publish = opts.publish ?? publishPendingMessageChanges;
  const send = opts.send ?? sendUserMessage;

  return new Elysia({ name: "chats-pending-message", },)
    .get(
      `${prefix}/chats/:id/pending-message`,
      async (ctx,) => {
        const identity = ctx as PendingMessageCtx;
        const auth = await authorize(identity, ctx.params.id, database,);
        if ("error" in auth) { return auth.error; }
        return jsonResponse(contract.pendingMessageState(ctx.params.id,),);
      },
      {
        params: ChatParams,
        response: {
          200: PendingMessageStateResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
      },
    )
    .post(
      `${prefix}/chats/:id/pending-message/answer`,
      async (ctx,) => {
        const identity = ctx as PendingMessageCtx;
        const auth = await authorize(identity, ctx.params.id, database, "write",);
        if ("error" in auth) { return auth.error; }
        const answer = ctx.body.answer.trim();
        if (!answer) {
          return jsonError("answer must be a non-empty string", HttpStatus.BadRequest,);
        }

        const result = contract.answer({ chatId: ctx.params.id, answer, },);
        if (!result.ok) {
          return jsonError(
            result.message,
            result.code === "no_pending_ask" ? HttpStatus.Conflict : HttpStatus.BadRequest,
          );
        }

        // Cleanup is best-effort: delivering the answer outranks a stale row.
        await deletePendingMessage(database, ctx.params.id,).catch((error: unknown,) => {
          getLogger().error(
            "failed to delete answered pending message",
            error instanceof Error ? error : new Error(String(error,),),
          );
        },);

        publish(contract,);
        return await send({
          database,
          config,
          userId: auth.userId,
          userRole: identity.userRole ?? null,
          chatId: result.chatId,
          body: { content: result.steer, idempotencyKey: `pending-message:${result.askId}`, },
          request: ctx.request as Request,
          requestId: identity.requestId,
        },);
      },
      {
        params: ChatParams,
        body: AnswerBody,
        response: {
          // Conservative: sendUserMessage() proxies a varied 201 create/replay body
          // (and may pass through generation error statuses); only route-owned
          // error/validation statuses are declared precisely here.
          201: t.Unknown(),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
          422: ErrorResponse,
          503: ErrorResponse,
        },
      },
    )
    .delete(
      `${prefix}/chats/:id/pending-message`,
      async (ctx,) => {
        const identity = ctx as PendingMessageCtx;
        const auth = await authorize(identity, ctx.params.id, database, "write",);
        if ("error" in auth) { return auth.error; }
        if (!contract.dismiss(ctx.params.id,)) {
          return jsonError("no pending message for this chat", HttpStatus.Conflict,);
        }

        await deletePendingMessage(database, ctx.params.id,).catch((error: unknown,) => {
          getLogger().error(
            "failed to delete dismissed pending message",
            error instanceof Error ? error : new Error(String(error,),),
          );
        },);

        publish(contract,);
        return jsonResponse(contract.pendingMessageState(ctx.params.id,),);
      },
      {
        params: ChatParams,
        response: {
          200: PendingMessageStateResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
          422: ErrorResponse,
        },
      },
    );
}

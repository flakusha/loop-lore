// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat-surface harness queue enqueue
 * (TASK-chat-queue-enqueue-member-gated-per-user-cap):
 * `POST /api/v1/chats/:id/harness/queue`.
 *
 * Member-gated, not admin-only: the caller must pass both `checkChatAccess`
 * (chat existence/visibility/moderation) and `checkChatMembership` (owner,
 * participant, or an `admin.chat` holder). The authenticated session supplies
 * `requestedBy`/`requestedRole`, and every queued turn binds its `chatId` to
 * the path — neither is accepted from the body. The per-user active-turn cap
 * ({@link MAX_CHAT_ACTIVE_TURNS_PER_USER}, counted across `queued` + `running`)
 * is enforced atomically with the insert; refusal is 429 TOO_MANY_REQUESTS.
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { WIRE_EFFORT_LEVELS, } from "../../aux-pipeline/effort-levels";
import { checkChatAccess, } from "../../chat/service";
import { type DB, } from "../../db/schema";
import { HarnessQueueEnqueueResponse, } from "../../frontend/alpine/admin-harness-schema";
import { type HarnessEffortLevel, } from "../../integrations/harness/adapter-types";
import { isConfiguredHarnessModel, } from "../../integrations/harness/model-config";
import {
  getHarnessTurnQueue,
  HarnessQueueError,
  type HarnessQueueTurnSpec,
  MAX_CHAT_ACTIVE_TURNS_PER_USER,
} from "../../integrations/harness/queue";
import { resolveTurnWorktreeRoot, } from "../../integrations/harness/repo-access/principal-scope";
import { getChildLogger, } from "../../logger";
import { principalKind, } from "../../middleware/principal-kind";
import { asError, } from "../../utils";
import { ErrorResponse, } from "../../validation/schemas";
import { checkChatMembership, } from "../chat-membership-guard";
import {
  ErrorCode,
  forbiddenResponse,
  HttpStatus,
  jsonError,
  jsonResponse,
  notFoundResponse,
  requireUserId,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { credentialRefusal, rawJsonBody, } from "./credential-refusal";
import { QUEUE_NOT_COMPOSED as NOT_COMPOSED, } from "./not-composed";
import { requireCaller, } from "./permissions";

const ChatQueueEffortSchema = t.Union(WIRE_EFFORT_LEVELS.map((level,) => t.Literal(level,)),);

/** One turn of a chat-scoped enqueue: chatId is bound to the path, never the body. */
const ChatQueueTurnSchema = t.Object({
  profile: t.String({ minLength: 1, },),
  prompt: t.String({ minLength: 1, },),
  actorId: t.String({ minLength: 1, },),
  turnKey: t.Optional(t.String({ minLength: 1, },),),
  personaId: t.Optional(t.String({ minLength: 1, },),),
  model: t.Optional(t.String({ minLength: 1, },),),
  effort: t.Optional(ChatQueueEffortSchema,),
  priority: t.Optional(t.Number(),),
  deadline: t.Optional(t.String({ format: "date-time", },),),
  worktreeRef: t.Optional(t.String(),),
},);

/** `POST /api/v1/chats/:id/harness/queue` body. */
const ChatQueueEnqueueRequest = t.Object({
  turns: t.Array(ChatQueueTurnSchema,),
  batchId: t.Optional(t.String({ minLength: 1, },),),
},);

const ChatQueueParams = t.Object({ id: t.String({ minLength: 1, },), },);

type ChatQueueTurnBody = {
  profile: string;
  prompt: string;
  actorId: string;
  turnKey?: string;
  personaId?: string;
  model?: string;
  effort?: HarnessEffortLevel;
  priority?: number;
  deadline?: string;
  worktreeRef?: string;
};

type ChatQueueEnqueueBody = {
  turns: ChatQueueTurnBody[];
  batchId?: string;
};

/**
 * Build the chat-surface harness queue route plugin.
 * @param opts - injected database handle for chat access/membership checks
 * @param prefix - mount prefix, the versioned root like every harness route
 * @returns the Elysia plugin, ready for `.use()`.
 */
export function harnessChatQueueRoutes(
  { database, }: { database: Kysely<DB> },
  prefix = "/api/v1",
) {
  return new Elysia({ name: "harness-chat-queue", },)
    // Body validation mirrors (and strips) unknown fields, so refuse
    // credential-bearing fields on the raw JSON before the parser runs.
    .onRequest(async (ctx,) => {
      const { request, } = ctx;
      if (request.method !== "POST") { return; }
      const { pathname, } = new URL(request.url,);
      if (!/\/chats\/[^/]+\/harness\/queue$/.test(pathname,)) { return; }
      const body = await rawJsonBody(request,);
      if (typeof body !== "object" || body === null || !Array.isArray((body as { turns?: unknown }).turns,)) { return; }
      return credentialRefusal({
        ...body,
        turns: (body as ChatQueueEnqueueBody).turns.map((turn,) => ({ ...turn, prompt: "", })),
      },);
    },)
    .guard({ beforeHandle: requireCaller, }, (app,) =>
      app.post(`${prefix}/chats/:id/harness/queue`, async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        const userRole = requestAuth(ctx,).userRole;
        const chatId = (ctx.params as { id: string }).id;

        const access = await checkChatAccess(database, chatId, userId, userRole,);
        if (!access.ok) {
          const error = access.error;
          return error.code === "not_found"
            ? notFoundResponse(error.message,)
            : forbiddenResponse(error.message,);
        }

        const membership = await checkChatMembership(database, chatId, userId, userRole,);
        if (!membership.ok) { return notFoundResponse(membership.error.message,); }

        const queue = getHarnessTurnQueue();
        if (!queue) { return jsonError(NOT_COMPOSED,); }

        const body = ctx.body as ChatQueueEnqueueBody;
        for (const turn of body.turns) {
          if (turn.model === undefined || isConfiguredHarnessModel(turn.model, turn.profile,)) { continue; }
          return jsonError({
            message: `model_not_allowed: model "${turn.model}" is not configured for profile "${turn.profile}"`,
            status: HttpStatus.BadRequest,
            code: ErrorCode.BadRequest,
          },);
        }

        try {
          const turns: HarnessQueueTurnSpec[] = [];
          for (const turn of body.turns) {
            let worktreeRef = turn.worktreeRef;
            if (worktreeRef) {
              const resolved = await resolveTurnWorktreeRoot({
                principal: { kind: principalKind("internal-service",), userId, },
                worktreeRef,
                repoRoot: process.cwd(),
              },);

              if (!resolved.ok) {
                return jsonError({
                  message: `worktree refused (${resolved.code}): ${resolved.message}`,
                  status: HttpStatus.BadRequest,
                  code: ErrorCode.BadRequest,
                },);
              }

              worktreeRef = resolved.branch;
            }

            turns.push({
              profile: turn.profile,
              prompt: turn.prompt,
              chatId,
              actorId: turn.actorId,
              ...(turn.turnKey !== undefined ? { turnKey: turn.turnKey, } : {}),
              ...(turn.personaId !== undefined ? { personaId: turn.personaId, } : {}),
              ...(turn.model !== undefined ? { model: turn.model, } : {}),
              ...(turn.effort !== undefined ? { effort: turn.effort, } : {}),
              ...(turn.priority !== undefined ? { priority: turn.priority, } : {}),
              ...(turn.deadline !== undefined ? { deadline: turn.deadline, } : {}),
              ...(worktreeRef !== undefined ? { worktreeRef, } : {}),
            },);
          }

          return jsonResponse(
            await queue.enqueue({
              requestedBy: userId,
              requestedRole: userRole ?? null,
              turns,
              batchId: body.batchId,
              maxActiveTurnsPerUser: MAX_CHAT_ACTIVE_TURNS_PER_USER,
            },),
          );
        } catch (error) {
          if (error instanceof HarnessQueueError) {
            if (error.code === "harness_disabled") {
              return jsonError(NOT_COMPOSED,);
            }

            if (error.code === "generation_paused") {
              return jsonError({
                message: error.message,
                status: HttpStatus.Conflict,
                code: ErrorCode.Conflict,
              },);
            }

            if (error.code === "requester_cap_exceeded") {
              return jsonError({
                message: error.message,
                status: HttpStatus.TooManyRequests,
                code: ErrorCode.TooManyRequests,
              },);
            }

            return jsonError({
              message: error.message,
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }

          getChildLogger("routes.harness",)?.error("Harness chat queue enqueue failed", asError(error,),);
          return jsonError({
            message: "Harness queue enqueue failed",
            status: HttpStatus.InternalServerError,
            code: ErrorCode.ServerError,
          },);
        }
      }, {
        params: ChatQueueParams,
        body: ChatQueueEnqueueRequest,
        detail: {
          summary: "Enqueue harness turns from chat membership",
          description:
            "Member-gated chat enqueue: admits the chat owner, chat participants, and admin.chat holders. Each turn binds chatId to the path and requestedBy/requestedRole to the authenticated session; the per-user active-turn cap (queued + running) is enforced atomically and refuses with 429 TOO_MANY_REQUESTS.",
          tags: ["Harness",],
        },
        response: {
          200: HarnessQueueEnqueueResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
          422: ErrorResponse,
          429: ErrorResponse,
          500: ErrorResponse,
          503: ErrorResponse,
        },
      },),);
}

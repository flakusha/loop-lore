// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness turn queue API (TASK-harness-multi-agent-turn-queue): enqueue a
 * batch of per-profile harness turns, list the queue's state, cancel a turn
 * that has not started. Admin-gated like the rest of the harness surface.
 * The queue is a process singleton composed at boot (start.ts), so an
 * unbooted or disabled integration reads 503 — the surface is inert, never
 * auto-anything.
 */
import { Elysia, t, } from "elysia";
import { type HarnessQueueTurnStatus, } from "../../db/enums";
import {
  HarnessQueueCancelResponse,
  HarnessQueueEnqueueRequest,
  HarnessQueueEnqueueResponse,
  HarnessQueueResponse,
  HarnessQueueTurnStatusSchema,
} from "../../frontend/alpine/admin-harness-schema";
import { type HarnessEffortLevel, } from "../../integrations/harness/adapter-types";
import { isConfiguredHarnessModel, } from "../../integrations/harness/model-config";
import { getHarnessTurnQueue, HarnessQueueError, } from "../../integrations/harness/queue";
import { MAX_QUEUE_LIMIT, } from "../../integrations/harness/queue-store";
import { getChildLogger, } from "../../logger";
import { requirePermission, } from "../../middleware/permissions";
import { asError, } from "../../utils";
import { parseIntOr, } from "../../utils/parse-number";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { credentialRefusal, rawJsonBody, } from "./credential-refusal";

import { resolveTurnWorktreeRoot, } from "../../integrations/harness/repo-access/principal-scope";
import { principalKind, } from "../../middleware/principal-kind";
import { QUEUE_NOT_COMPOSED as NOT_COMPOSED, } from "./not-composed";

/** The enqueue body is `HarnessQueueEnqueueRequest` from the canonical schema. */
/** One decoded enqueue body: the canonical schema's turn fields. */
type QueueEnqueueBody = {
  turns: {
    profile: string;
    prompt: string;
    chatId: string;
    actorId: string;
    turnKey?: string;
    personaId?: string;
    model?: string;
    effort?: HarnessEffortLevel;
    priority?: number;
    deadline?: string;
    worktreeRef?: string;
  }[];
  batchId?: string;
};

/**
 * Build the harness queue route plugin.
 * @param prefix - Mount prefix. Admin-gated like the rest of the harness
 *   surface, so the default is the versioned root.
 * @returns The Elysia plugin, ready for `.use()`.
 */
export function harnessQueueRoutes(prefix = "/api/v1",) {
  const guard = requirePermission("admin.system",);
  const denied = { 403: ErrorResponse, } as const;

  return new Elysia({ name: "harness-queue", },)
    // The body mirror strips unknown fields before the handler, so the
    // credential refusal runs on the raw JSON instead.
    .onRequest(async (ctx,) => {
      const { request, } = ctx;
      if (request.method !== "POST" || !new URL(request.url,).pathname.endsWith("/harness/queue",)) { return; }
      const body = await rawJsonBody(request,);
      if (typeof body !== "object" || body === null || !Array.isArray((body as { turns?: unknown }).turns,)) { return; }
      // The prompt is free text; every other field is scanned by the guard.
      return credentialRefusal({
        ...body,
        turns: (body as QueueEnqueueBody).turns.map((turn,) => ({ ...turn, prompt: "", })),
      },);
    },)
    .guard({ beforeHandle: guard, }, (app,) =>
      app
        .post(`${prefix}/harness/queue`, async (ctx,) => {
          const queue = getHarnessTurnQueue();
          if (!queue) { return jsonError(NOT_COMPOSED,); }

          // The turn runs LATER under this principal: snapshot it at enqueue
          // time so the dispatch gate re-judges the enqueueing identity.
          const principal = ctx as { userId?: string; userRole?: string };
          if (!principal.userId) {
            return jsonError({
              message: "queue enqueue requires an authenticated principal",
              status: HttpStatus.Unauthorized,
              code: ErrorCode.Unauthorized,
            },);
          }

          const body = ctx.body as QueueEnqueueBody;

          for (const turn of body.turns) {
            if (turn.model === undefined || isConfiguredHarnessModel(turn.model, turn.profile,)) { continue; }
            return jsonError({
              message: `model_not_allowed: model "${turn.model}" is not configured for profile "${turn.profile}"`,
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }

          try {
            // Resolve every named worktree here, from the authenticated
            // identity and the server cwd — never from a body-supplied path.
            const turns: typeof body.turns = [];
            for (const turn of body.turns) {
              if (!turn.worktreeRef) {
                turns.push(turn,);
                continue;
              }

              const resolved = await resolveTurnWorktreeRoot({
                principal: { kind: principalKind("internal-service",), userId: principal.userId, },
                worktreeRef: turn.worktreeRef,
                repoRoot: process.cwd(),
              },);

              if (!resolved.ok) {
                return jsonError({
                  message: `worktree refused (${resolved.code}): ${resolved.message}`,
                  status: HttpStatus.BadRequest,
                  code: ErrorCode.BadRequest,
                },);
              }

              turns.push({ ...turn, worktreeRef: resolved.branch, },);
            }

            return jsonResponse(
              await queue.enqueue({
                requestedBy: principal.userId,
                requestedRole: principal.userRole ?? null,
                turns,
                batchId: body.batchId,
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

              return jsonError({
                message: error.message,
                status: HttpStatus.BadRequest,
                code: ErrorCode.BadRequest,
              },);
            }

            getChildLogger("routes.harness",)?.error("Harness queue enqueue failed", asError(error,),);
            return jsonError({
              message: "Harness queue enqueue failed",
              status: HttpStatus.InternalServerError,
              code: ErrorCode.ServerError,
            },);
          }
        }, {
          body: HarnessQueueEnqueueRequest,
          response: {
            200: HarnessQueueEnqueueResponse,
            400: ErrorResponse,
            409: ErrorResponse,
            422: ErrorResponse,
            503: ErrorResponse,
            ...denied,
          },
        },)
        .get(`${prefix}/harness/queue`, async (ctx,) => {
          const queue = getHarnessTurnQueue();
          if (!queue) { return jsonError(NOT_COMPOSED,); }

          const q = ctx.query as Record<string, string | undefined>;
          const limit = parseIntOr(q.limit ?? "", Number.NaN,);
          const items = await queue.listTurns({
            batchId: q.batchId,
            status: q.status as HarnessQueueTurnStatus | undefined,
            limit: Number.isFinite(limit,) && limit > 0
              ? Math.min(Math.trunc(limit,), MAX_QUEUE_LIMIT,)
              : undefined,
          },);

          const occupancy = await queue.occupancy();
          return jsonResponse({ items, occupancy, },);
        }, {
          query: t.Object({
            batchId: t.Optional(t.String({},),),
            limit: t.Optional(t.String({},),),
            status: t.Optional(HarnessQueueTurnStatusSchema,),
          },),
          response: { 200: HarnessQueueResponse, ...denied, 422: ErrorResponse, },
        },)
        .post(`${prefix}/harness/queue/turns/:id/cancel`, async (ctx,) => {
          const queue = getHarnessTurnQueue();
          if (!queue) { return jsonError(NOT_COMPOSED,); }

          const { id, } = ctx.params as { id: string };
          const result = await queue.cancel(id,);
          if (result.ok) { return jsonResponse({ ok: true, },); }

          return result.code === "unknown_turn"
            ? jsonError({
              message: `Queue turn "${id}" not found`,
              status: HttpStatus.NotFound,
              code: ErrorCode.NotFound,
            },)
            : jsonError({
              message: result.reason,
              status: HttpStatus.Conflict,
              code: ErrorCode.Conflict,
            },);
        }, {
          params: t.Object({ id: t.String({ minLength: 1, },), },),
          response: {
            200: HarnessQueueCancelResponse,
            404: ErrorResponse,
            409: ErrorResponse,
            422: ErrorResponse,
            ...denied,
          },
        },)
        .post(`${prefix}/harness/queue/turns/:id/priority`, async (ctx,) => {
          const queue = getHarnessTurnQueue();
          if (!queue) { return jsonError(NOT_COMPOSED,); }

          const { id, } = ctx.params as { id: string };
          const { priority, } = ctx.body as { priority: number };
          const result = await queue.reprioritise(id, priority,);
          if (result.ok) { return jsonResponse({ ok: true, },); }

          return result.code === "unknown_turn"
            ? jsonError({
              message: `Queue turn "${id}" not found`,
              status: HttpStatus.NotFound,
              code: ErrorCode.NotFound,
            },)
            : jsonError({
              message: result.reason,
              status: HttpStatus.Conflict,
              code: ErrorCode.Conflict,
            },);
        }, {
          params: t.Object({ id: t.String({ minLength: 1, },), },),
          body: t.Object({ priority: t.Integer({},), },),
          response: {
            200: HarnessQueueCancelResponse,
            404: ErrorResponse,
            409: ErrorResponse,
            422: ErrorResponse,
            ...denied,
          },
        },)
        .post(`${prefix}/harness/queue/turns/:id/interrupt`, async (ctx,) => {
          const queue = getHarnessTurnQueue();
          if (!queue) { return jsonError(NOT_COMPOSED,); }

          const { id, } = ctx.params as { id: string };
          const body = ctx.body as { reason?: string } | undefined;
          const result = await queue.interrupt(id, body?.reason === undefined ? undefined : { reason: body.reason, },);
          if (result.ok) { return jsonResponse({ ok: true, },); }

          return result.code === "unknown_turn"
            ? jsonError({
              message: `Queue turn "${id}" not found`,
              status: HttpStatus.NotFound,
              code: ErrorCode.NotFound,
            },)
            : jsonError({
              message: result.reason,
              status: HttpStatus.Conflict,
              code: ErrorCode.Conflict,
            },);
        }, {
          params: t.Object({ id: t.String({ minLength: 1, },), },),
          body: t.Optional(t.Object({ reason: t.Optional(t.String({},),), },),),
          response: {
            200: HarnessQueueCancelResponse,
            404: ErrorResponse,
            409: ErrorResponse,
            422: ErrorResponse,
            ...denied,
          },
        },),);
}

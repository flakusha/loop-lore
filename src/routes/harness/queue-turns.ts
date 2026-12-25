// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness queue turn-control API: cancel, reprioritise, and interrupt turns
 * (`/harness/queue/turns/:id/{cancel,priority,interrupt}`). Split out of
 * `queue.ts` for the file-size gate; handlers are moved verbatim and the
 * sub-plugin self-guards with `admin.system`, like the sibling harness
 * sub-plugins.
 */
import { Elysia, t, } from "elysia";
import {
  HarnessQueueCancelResponse,
} from "../../frontend/alpine/admin-harness-schema";
import { getHarnessTurnQueue, } from "../../integrations/harness/queue";
import { requirePermission, } from "../../middleware/permissions";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { QUEUE_NOT_COMPOSED as NOT_COMPOSED, } from "./not-composed";

/**
 * Build the harness queue turn-control sub-plugin.
 * @param prefix - mount prefix, matching the parent plugin.
 * @returns The Elysia plugin, ready for `.use()`.
 */
export function harnessQueueTurnRoutes(prefix = "/api/v1",) {
  const guard = requirePermission("admin.system",);
  const denied = { 403: ErrorResponse, } as const;

  return new Elysia({ name: "harness-queue-turns", },)
    .guard({ beforeHandle: guard, }, (app,) =>
      app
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
            503: ErrorResponse,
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
            503: ErrorResponse,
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
            503: ErrorResponse,
            ...denied,
          },
        },),);
}

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct harness turn cancel (TASK-harness-turn-cancel):
 * `POST /api/v1/harness/turns/:turnId/cancel` — the Stop action for a
 * `/harness` turn, which never creates a generation attempt for
 * `/generation/cancel` to reach (queued turns keep their own
 * `/harness/queue/turns/:id/cancel`).
 *
 * Authenticated like the permission-approval surface; the admission
 * cascade (live role, ownership, per-thread binding) is re-run inside the
 * cancel by `cancelLiveHarnessTurn` at cancel time. Every outcome is one
 * JSON shape — `{ ok, turnId, state, message? }` — with `state` one of
 * `cancelled` (200), `already-finished` (200), `not-found` (404),
 * `forbidden` (403), `not-cancellable` (409).
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { cancelLiveHarnessTurn, } from "../../integrations/harness/live-turns";
import { ErrorResponse, } from "../../validation/schemas";
import {
  HttpStatus,
  type HttpStatusCode,
  jsonResponse,
  requireUserId,
} from "../http-utils";
import { requireCaller, } from "./permissions";

/** The one cancel-outcome body every state answers with. */
const turnCancelBody = t.Object({
  ok: t.Boolean({},),
  turnId: t.String({ minLength: 1, },),
  state: t.Union([
    t.Literal("cancelled",),
    t.Literal("already-finished",),
    t.Literal("not-found",),
    t.Literal("forbidden",),
    t.Literal("not-cancellable",),
  ],),
  message: t.Optional(t.String({},),),
},);

/**
 * Build the direct-turn cancel route plugin.
 * @param opts - injected database handle (the cascade re-reads role and
 *   thread binding from it at cancel time)
 * @param prefix - mount prefix, the versioned root like every harness route
 * @returns the Elysia plugin, ready for `.use()`.
 */
export function harnessTurnCancelRoutes(
  { database, }: { database: Kysely<DB> },
  prefix = "/api/v1",
) {
  return new Elysia({ name: "harness-turn-cancel", },)
    .guard(
      { beforeHandle: requireCaller, },
      (app,) =>
        app.post(`${prefix}/harness/turns/:turnId/cancel`, async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          const { turnId, } = ctx.params as { turnId: string };
          const body = (ctx.body ?? {}) as {
            chatId?: string;
            reason?: string;
            source?: string;
            detail?: string;
          };

          const outcome = await cancelLiveHarnessTurn({
            database,
            turnId,
            chatId: body.chatId,
            userId,
            reason: body.reason,
            source: body.source,
            detail: body.detail,
          },);

          if (outcome.ok) {
            return jsonResponse({ ok: true, turnId, state: outcome.state, },);
          }

          const status: HttpStatusCode = outcome.state === "not-found"
            ? HttpStatus.NotFound
            : outcome.state === "forbidden"
            ? HttpStatus.Forbidden
            : HttpStatus.Conflict;

          return jsonResponse(
            { ok: false, turnId, state: outcome.state, message: outcome.reason, },
            status,
          );
        }, {
          params: t.Object({ turnId: t.String({ minLength: 1, },), },),
          body: t.Optional(t.Object({
            chatId: t.Optional(t.String({},),),
            turnId: t.Optional(t.String({},),),
            reason: t.Optional(t.String({},),),
            source: t.Optional(t.String({},),),
            detail: t.Optional(t.String({},),),
          },),),
          response: {
            200: turnCancelBody,
            401: ErrorResponse,
            403: turnCancelBody,
            404: turnCancelBody,
            409: turnCancelBody,
            422: ErrorResponse,
          },
        },),
    );
}

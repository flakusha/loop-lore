// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /api/v1/agency/spend — POST endpoint that debits story points for the
 * calling actor. Mounted from `src/routes/agency/index.ts` and registered
 * via the v1 barrel (`src/routes/v1/standalone-surface.ts`).
 *
 * Body: { actor_id: string, amount: number, reason?: string, world_id?: string|null }
 * Response: StoryPointLedger JSON (or 400 on insufficient / invalid amount).
 */
import { Elysia, t, } from "elysia";
import { getChildLogger, } from "../../logger";
import {
  InsufficientStoryPointsError,
  spendStoryPoints,
} from "../../services/agency/story-points";
import { ErrorResponse, } from "../../validation/schemas";
import {
  forbiddenResponse,
  internalErrorResponse,
  jsonError,
  jsonResponse,
  requireUserId,
} from "../http-utils";

/**
 * @param {{ database: import("kysely").Kysely<import("../../db/schema").DB> }} opts
 * @param opts.database
 * @param {unknown} prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { agency: { spend: { post: { ...; }; }; }; }; }, { ...; }, { ...; }>}
 */
export function agencySpendRoute(
  opts: { database: import("kysely").Kysely<import("../../db/schema").DB> },
  prefix = "/api/v1",
) {
  const { database, } = opts;
  return new Elysia({ name: "agency-spend", },)
    .post(
      `${prefix}/agency/spend`,
      async (ctx,) => {
        const body = ctx.body as { actor_id: string; amount: number; reason?: string; world_id?: string | null };
        // actor_id and amount are already narrowed by the t.Object schema below
        // (t.String({minLength:1}) / t.Integer({minimum:1})) — Elysia rejects a
        // malformed body with 422 before this handler runs, so the manual shape
        // checks would be unreachable. Only the authz checks live here.
        // Authz: the calling session must own the actor whose story points
        // are being debited. Without this, a client could debit any actor's
        // balance by supplying a foreign actor_id.
        const authUserId = requireUserId(ctx,);
        if (typeof authUserId !== "string") { return authUserId; }
        if (body.actor_id !== authUserId) {
          return forbiddenResponse("actor_id must match the authenticated session",);
        }

        try {
          const ledger = await spendStoryPoints(database, {
            actorId: body.actor_id,
            worldId: body.world_id ?? null,
            amount: body.amount,
            reason: body.reason ?? null,
          },);

          return jsonResponse(ledger,);
        } catch (err) {
          if (err instanceof InsufficientStoryPointsError) {
            return jsonError({
              message: `Not enough story points (have ${err.available}, need ${err.requested})`,
              status: 400,
            },);
          }

          // An unexpected failure is a server invariant, not a client error:
          // log the real cause and answer a generic 500 instead of echoing the
          // driver message (table/column/file names) back to the caller.
          getChildLogger("routes.agency-spend",)?.error("spend failed", err instanceof Error ? err : undefined,);
          return internalErrorResponse("Internal server error",);
        }
      },
      {
        body: t.Object({
          actor_id: t.String({ minLength: 1, },),
          amount: t.Integer({ minimum: 1, },),
          reason: t.Optional(t.String(),),
          world_id: t.Optional(t.Union([t.String(), t.Null(),],),),
        },),
        response: {
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          422: ErrorResponse,
          500: ErrorResponse,
        },
        detail: {
          summary: "Debit story points from an actor",
          description: "Spend story points — used by the chat composer chip and reroll flows.",
          tags: ["Agency",],
        },
      },
    );
}

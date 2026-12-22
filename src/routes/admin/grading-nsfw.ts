// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Admin-only aggregate read for the opt-in NSFW/refusal rankings. */
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { readNsfwRankings, } from "../../models/ranking-nsfw";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { jsonResponse, requirePermissionUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { GradingCtx, } from "./grading";

/**
 * @param opts - database handle
 * @param prefix - route prefix (`/api` in production)
 */
export function gradingNsfwRoutes(
  opts: { database: Kysely<DB> },
  prefix = "/api",
): Elysia {
  return new Elysia({ name: "admin-grading-nsfw", },)
    .get(`${prefix}/admin/grading/nsfw-rankings`, async (ctx: GradingCtx,) => {
      const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
      if (typeof userId !== "string") { return userId; }

      return jsonResponse({ rows: await readNsfwRankings(opts.database,), },);
    }, {
      response: {
        200: SuccessResponse,
        401: ErrorResponse,
        403: ErrorResponse,
      },
      detail: {
        summary: "Get NSFW/refusal capability rankings",
        description: "Aggregate-only, opt-in rows. No prompt, message or chat identifiers. Admin only.",
        tags: ["Admin", "Grading",],
      },
    },);
}

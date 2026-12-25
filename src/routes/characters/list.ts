// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { ActorVisibility, } from "../../db/enums";
import { canAccessNsfw, } from "../../middleware/nsfw-gate";
import { NSFW_RATINGS, } from "../../middleware/nsfw-gate/constants";
import { can, } from "../../users/permissions";
import {
  ActorsQuery,
  ErrorResponse,
} from "../../validation/schemas";
import { jsonPaginated, parsePagination, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { actors: { get: { body: unknown; params: {}; query: { ...; }; headers: unknown; response: { ...; }; }; }; }; }, { .....}
 */
export function listRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;
  // Required config (see HandlerOpts); an absent NSFW section fails closed at
  // the gate instead of falling back to "allow".
  const nsfwConfig = opts.config;

  return new Elysia({ name: "characters-list", },)
    .get(
      `${prefix}/actors`,
      async (ctx,) => {
        const type = ctx.query.type;
        const { page, pageSize, } = parsePagination(new URL(ctx.request.url,).searchParams,);
        const offset = (page - 1) * pageSize;

        let countQuery = database.selectFrom("actors",).select(database.fn.countAll<number>().as("total",),);
        let listQuery = database.selectFrom("actors",).selectAll();

        if (type) {
          countQuery = countQuery.where("actor_type", "=", type,);
          listQuery = listQuery.where("actor_type", "=", type,);
        }

        const { userId, userRole, } = requestAuth(ctx,);
        if (userId) {
          // N1 (DECISIONS Addendum E): the detail-read rule (`read.ts:47-48`)
          // plus the owned arm. The old `owner_id IS NULL` arm leaked other
          // users' personas and null-owner private rows. Admin/solo sees
          // everything, exactly like the single-actor read.
          if (!can(userRole, "admin.character",)) {
            countQuery = countQuery.where((eb,) =>
              eb.or([
                eb("visibility", "=", ActorVisibility.Public,),
                eb("user_id", "=", userId,),
                eb("owner_id", "=", userId,),
              ],)
            );

            listQuery = listQuery.where((eb,) =>
              eb.or([
                eb("visibility", "=", ActorVisibility.Public,),
                eb("user_id", "=", userId,),
                eb("owner_id", "=", userId,),
              ],)
            );
          }
        } else if (can(userRole, "character.view",)) {
          // Guest tier: an account-less visitor sees exactly the set the
          // single-actor read admits (GET /api/actors/:actorId) — PUBLIC
          // actors only. Gated on the role so a null id WITHOUT the tier
          // (derive denied the request, bare test double) matches nothing —
          // no account-less enumeration of every user's private cast.
          countQuery = countQuery.where("visibility", "=", ActorVisibility.Public,);
          listQuery = listQuery.where("visibility", "=", ActorVisibility.Public,);
        } else {
          // No identity and no guest tier: the derive denied this request —
          // ids are non-null PKs, so this matches nothing.
          countQuery = countQuery.where("id", "is", null,);
          listQuery = listQuery.where("id", "is", null,);
        }

        // NSFW rating filter (BUG-character-list-and-detail-expose-nsfw-rated-
        // characters-to-ga): a principal who fails the NSFW gate never sees
        // NSFW-rated actors in the list — server-side, like the encounters
        // world list. Only EXPLICIT nsfw_* ratings are filtered; unrated and
        // SFW rows stay visible. A caller always sees their OWN actors.
        const gate = userId === null
          ? { allowed: false, }
          : await canAccessNsfw(database, nsfwConfig, userId,);

        if (!gate.allowed) {
          countQuery = countQuery.where((eb,) =>
            eb.or([
              eb("content_rating", "is", null,),
              eb("content_rating", "not in", NSFW_RATINGS,),
              eb("owner_id", "=", userId,),
            ],)
          );

          listQuery = listQuery.where((eb,) =>
            eb.or([
              eb("content_rating", "is", null,),
              eb("content_rating", "not in", NSFW_RATINGS,),
              eb("owner_id", "=", userId,),
            ],)
          );
        }

        const countResult = await countQuery.executeTakeFirst();
        const total = countResult?.total ?? 0;
        const actors = await listQuery.orderBy("display_name", "asc",).limit(pageSize,).offset(offset,).execute();

        return jsonPaginated({ data: actors, total, page, pageSize, },);
      },
      {
        query: ActorsQuery,
        response: {
          200: t.Object({ data: t.Array(t.Any(),), total: t.Number(), page: t.Number(), pageSize: t.Number(), },),
          401: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "List actors",
          description: "List characters and other actors. Supports pagination and type filtering.",
          tags: ["Characters",],
        },
      },
    );
}

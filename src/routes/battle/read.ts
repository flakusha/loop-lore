// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { loadBattlePanelPayload, } from "../../assistant/commands/battle-utils";
import { getBattle, } from "../../rpg/service/battles";
import { notFound, } from "../../validation/middleware";
import { ErrorResponse, } from "../../validation/schemas";
import { chatAccess, } from "../chat-sections/access";
import { jsonResponse, requireUserId, } from "../http-utils";
import type { HandlerOpts, } from "./types";

type ReadBattleCtx = {
  userId?: string | null;
  userRole?: string | null;
  params: { id: string };
};

/**
 * Mount the persisted battle read route: GET /api/battle/:id.
 * Auth mirrors chat ownership: the battle's chat must be readable by the caller.
 * @param opts
 * @param prefix
 * @returns {Elysia}
 */
export function battleReadRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "battle-read", },)
      .get(
        `${prefix}/battle/:id`,
        async (ctx: ReadBattleCtx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          const id = ctx.params.id;
          const battle = await getBattle({ database, }, id,);
          if (!battle) { return notFound("Battle not found",); }

          const allowed = await chatAccess(
            database,
            battle.chatId,
            userId,
            ctx.userRole ?? null,
          );

          if (!allowed) { return notFound("Battle not found",); }

          const payload = await loadBattlePanelPayload(database, battle,);
          return jsonResponse({ battleId: battle.id, ...payload, },);
        },
        {
          params: t.Object({ id: t.String(), },),
          response: {
            200: t.Any(),
            401: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
          detail: {
            summary: "Read persisted battle",
            description:
              "Return the battle panel payload and deterministic terminal summary for an owned chat's battle.",
            tags: ["Battle",],
          },
        },
      )
  );
}

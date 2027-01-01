// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { cardExtensions, cardTags, } from "../../characters/card-settings";
import { jsonParseOr, } from "../../utils";
import {
  ActorIdParams,
  ErrorResponse,
} from "../../validation/schemas";
import { jsonResponse, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { loadVisibleActor, } from "./read";
import type { HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { actors: { ":actorId": { ...; }; }; }; }, { ...; }, { ...; }>}
 */
export function cardRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return new Elysia({ name: "characters-card", },)
    .get(
      `${prefix}/actors/:actorId/card`,
      async (ctx,) => {
        const loaded = await loadVisibleActor(database, ctx.params.actorId, requestAuth(ctx,),);
        if (!loaded.ok) { return loaded.response; }
        const { actor, } = loaded;

        const tags = cardTags(actor.settings,) ?? [];
        const card = {
          spec: "chara_card_v2",
          spec_version: "2.0",
          data: {
            name: actor.display_name,
            description: actor.description ?? "",
            personality: actor.personality ?? "",
            appearance: actor.appearance ?? "",
            default_outfit: actor.default_outfit ?? "",
            outfits: actor.outfits ? jsonParseOr(actor.outfits, [],) : [],
            scenario: actor.scenario ?? "",
            first_mes: actor.welcome_message ?? "",
            mes_example: actor.mes_example ?? "",
            system_prompt: actor.system_prompt ?? "",
            post_history_instructions: actor.post_history_instructions ?? "",
            alternate_greetings: actor.alternate_greetings ? jsonParseOr(actor.alternate_greetings, [],) : [],
            creator_notes: actor.creator_notes ?? "",
            creator: actor.creator ?? "",
            character_version: actor.character_version ?? "",
            tags,
            // The card's own extensions blob (an imported card has no column
            // for it) lives in `settings` - restore it so the shared card view
            // shows what was imported.
            extensions: cardExtensions(actor.settings,) ?? {},
          },
        };

        return jsonResponse(card,);
      },
      {
        params: ActorIdParams,
        response: {
          200: t.Any(),
          401: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Get character card",
          description: "Get actor as a Chara Card v2 specification. Used for import/export compatibility.",
          tags: ["Characters",],
        },
      },
    );
}

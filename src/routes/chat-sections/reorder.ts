// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { ErrorResponse, } from "../../validation/schemas";
import { jsonResponse, } from "../http-utils";
import { requireChatAccess, } from "./access";
import { ChatSectionReorderBody, type HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { sections: { ...; }; }; }; }; }, { ...; }, { ...; }>}
 */
export function reorderRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "chat-sections-reorder", },)
      // ── Reorder sections ──────────────────────────────────
      .post(
        `${prefix}/chats/:id/sections/reorder`,
        async (ctx,) => {
          const access = await requireChatAccess(ctx, database,);
          if (access instanceof Response) { return access; }
          const { chatId, } = access;

          const { sectionIds, } = ctx.body as { sectionIds: string[] };
          if (!Array.isArray(sectionIds,)) { return jsonResponse({ error: "sectionIds must be an array", }, 400,); }

          const existing = await database
            .selectFrom("chat_sections",)
            .select("id",)
            .where("chat_id", "=", chatId,)
            .execute();

          const existingIds = new Set(Array.from(existing, (s,) => s.id,),);
          if (sectionIds.length !== existingIds.size || new Set(sectionIds,).size !== sectionIds.length) {
            return jsonResponse({ error: "sectionIds must contain every section exactly once", }, 400,);
          }

          if (sectionIds.some((id,) => !existingIds.has(id,))) {
            return jsonResponse({ error: "sectionIds contains an unknown section", }, 400,);
          }

          await database.transaction().execute(async (tx,) => {
            let index = 1;
            for (const sectionId of sectionIds) {
              await tx
                .updateTable("chat_sections",)
                .set({ sort_index: index++, updated_at: new Date().toISOString(), },)
                .where("id", "=", sectionId,)
                .execute();
            }
          },);

          return jsonResponse({ ok: true, },);
        },
        {
          params: t.Object({ id: t.String(), },),
          body: ChatSectionReorderBody,
          response: {
            200: t.Object({ ok: t.Boolean(), },),
            400: ErrorResponse,
            401: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
          detail: {
            summary: "Reorder chat sections",
            description: "Set the ordering of a chat's sections (full list of section ids).",
            tags: ["Chats", "Sections",],
          },
        },
      )
  );
}

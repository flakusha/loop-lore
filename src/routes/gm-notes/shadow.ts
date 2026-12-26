// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * GM Notes — shadow notes CRUD.
 *
 * The list/create/delete shape is shared with whitenotes in `./shared`;
 * this file supplies the shadow-notes configuration and chains the
 * shadow-only reveal endpoint onto the shared plugin.
 */
import { t, } from "elysia";
import { checkChatSettingsAccess, } from "../../chat/service";
import { registerContentVersion, } from "../../db/content-version";
import { ShadowNoteStatus, ShadowNoteVisibility, } from "../../db/enums-gm";
import { assertValidWrite, } from "../../db/validators/enforce";
import { getChildLogger, } from "../../logger";
import { jsonParseOr, safeJsonStringify, } from "../../utils";
import { ErrorResponse, } from "../../validation/schemas";
import {
  forbiddenResponse as forbidden,
  jsonNoContent,
  notFoundResponse as notFound,
  requireUserId,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { injectShadowRevealNarration, } from "./narration";
import { NoteIdParams, RevealBody, ShadowNoteBody, } from "./schemas";
import { type GmNoteBuildArgs, gmNoteRoutes, } from "./shared";
import type { HandlerOpts, } from "./types";

// Base `content_version` 0 projection for `shadow_notes` (columns added by
// migration 034). GM-authored content, so integrity tracking matters.
registerContentVersion("shadow_notes", 0, [
  "chat_id",
  "type",
  "content",
  "status",
  "visibility",
  "author_type",
],);

/**
 * Shadow-notes routes: shared CRUD from `./shared` plus the reveal endpoint.
 * @param opts - route options (database handle)
 * @param prefix - route prefix
 * @returns the mounted plugin
 */
export function shadowRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    gmNoteRoutes({
      config: {
        pluginName: "gm-notes-shadow",
        segment: "shadow-notes",
        table: "shadow_notes",
        bodySchema: ShadowNoteBody,
        notFoundMessage: "Shadow note not found",
        orderColumns: ["created_at",],
        decorateRow: (row,) => ({
          ...row,
          // `revealed_to` is a JSON-array text column — decode for callers.
          revealed_to: row.revealed_to
            ? jsonParseOr<string[]>(row.revealed_to as string, [],)
            : null,
        }),
        buildRow: async ({ body, chatId: id, noteId, now, }: GmNoteBuildArgs<typeof ShadowNoteBody.static>,) => {
          const noteRow = {
            id: noteId,
            chat_id: id,
            type: body.type as never,
            content: body.content,
            status: ShadowNoteStatus.Hidden,
            visibility: (body.visibility ?? ShadowNoteVisibility.UserVisible) as never,
            created_at: now,
            // author_type is optional in the body; the DB column defaults
            // to "user" for legacy callers. We forward the explicit value
            // when present so GM-panel callers can tag gm/system notes.
            author_type: (body.authorType ?? "user") as never,
            expires_at: body.expiresAt ?? null,
            // Free-form trigger expression — stored verbatim except that
            // control characters (C0 + DEL) are stripped: they carry no
            // meaning, break the one-line prompt rendering, and are a
            // log-injection vector.
            //
            // `\p{Cc}` is C0 + DEL + C1(0080-009F); the callback drops only
            // C0 + DEL and passes C1 back, matching the previous literal class
            // exactly. Not a `v`-flag class difference: the tsconfig targets
            // ES6, where `v` does not exist.
            trigger_condition: body.triggerCondition?.replace(/\p{Cc}/gu, (ch,) => ch >= "\u{80}" ? ch : "",) ?? null,
          };

          assertValidWrite("shadow_notes", noteRow,);
          return noteRow;
        },
      },
      opts,
      prefix,
    },)
      .post(
        `${prefix}/chats/:id/shadow-notes/:noteId/reveal`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = requestAuth(ctx,).userRole;
          const { id, noteId, } = ctx.params as { id: string; noteId: string };

          const access = await checkChatSettingsAccess(database, id, userId, userRole,);
          if (!access.ok) { return forbidden(); }

          const body = ctx.body as typeof RevealBody.static;
          const incoming = body?.revealedTo ?? [];

          const outcome = await database.transaction().execute(async (trx,) => {
            // Fetch content + reveal bookkeeping inside the transaction so
            // concurrent reveals serialize and no append is lost.
            const note = await trx
              .selectFrom("shadow_notes",)
              .select(["content", "status", "visibility", "revealed_to",],)
              .where("id", "=", noteId,)
              .where("chat_id", "=", id,)
              .executeTakeFirst();

            if (!note) { return { kind: "notfound" as const, }; }

            // Append + dedupe; only real arrays feed the append — hostile
            // stored values (objects, bare strings) count as no audience.
            const parsed = note.revealed_to
              ? jsonParseOr<unknown>(note.revealed_to, [],)
              : [];

            const existing = Array.isArray(parsed,) ? parsed : [];

            const unique = new Set([...existing, ...incoming,],);
            const revealedTo = Array.from(unique,);

            // `revealed:hidden` is drift per the status x visibility invariant,
            // so revealing also flips visibility; revealed notes are excluded
            // from LLM injection by `status`, so the flip only affects reading.
            const nextVisibility = note.visibility === ShadowNoteVisibility.UserVisible
              ? note.visibility
              : ShadowNoteVisibility.UserVisible;

            assertValidWrite("shadow_notes", { status: ShadowNoteStatus.Revealed, visibility: nextVisibility, },);

            const serialized = safeJsonStringify(revealedTo,);
            const result = await trx
              .updateTable("shadow_notes",)
              .set({
                status: ShadowNoteStatus.Revealed,
                visibility: nextVisibility,
                revealed_to: serialized.ok ? serialized.value : note.revealed_to,
              },)
              .where("id", "=", noteId,)
              .where("chat_id", "=", id,)
              .executeTakeFirst();

            if (Number(result?.numUpdatedRows ?? 0,) === 0) { return { kind: "notfound" as const, }; }

            const wasRevealed = note.status === ShadowNoteStatus.Revealed;
            // Narrate only on the hidden -> revealed transition — re-revealing
            // must not re-emit; gm_only reveals never narrate (dev log only).
            // Narration runs inside the transaction so a failure rolls the
            // reveal back and the transition stays retryable.
            if (!wasRevealed && note.visibility === ShadowNoteVisibility.UserVisible) {
              await injectShadowRevealNarration(trx, id, note.content,);
            }

            return { kind: "ok" as const, note, revealedTo, nextVisibility, wasRevealed, };
          },);

          if (outcome.kind === "notfound") { return notFound("Shadow note not found",); }
          const { note, wasRevealed, } = outcome;

          if (!wasRevealed && note.visibility !== ShadowNoteVisibility.UserVisible) {
            try {
              getChildLogger("gm-notes",)?.info(
                "gm.note.reveal: gm_only note revealed — narration suppressed",
                { chatId: id, noteId, visibility: note.visibility, },
              );
            } catch {
              // Post-commit logging must never fail an already-committed reveal.
            }
          }

          return jsonNoContent();
        },
        {
          params: NoteIdParams,
          body: RevealBody,
          response: {
            204: t.Void(),
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
          },
        },
      )
  );
}

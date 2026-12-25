// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat import route: accepts the text of a loop-lore JSON export or a
 * SillyTavern JSONL transcript and creates a chat owned by the caller.
 */
import { type Context, Elysia, t, } from "elysia";
import { MAX_IMPORT_BYTES, normalizeChatImport, } from "../../chat/import/normalizer";
import type { TranslatorFn, } from "../../i18n/types";
import { can, } from "../../users/permissions";
import { ErrorResponse, } from "../../validation/schemas";
import {
  badRequestResponse as badRequest,
  forbiddenResponse as forbidden,
  jsonCreated,
  requireUserId,
} from "../http-utils";
import { importChat, } from "./import-service";
import type { HandlerOpts, } from "./types";

/** Auth fields injected by the global derive; kept out of Elysia's inferred ctx. */
interface AuthContext {
  userId: string | null;
  userRole: string | null;
  t?: TranslatorFn;
}
type Ctx = Context & AuthContext;

const ChatImportBody = t.Object({
  /**
   * Raw file text; the format is detected server-side. The character cap
   * mirrors the normalizer byte cap so an oversized upload is rejected at
   * the schema layer before parsing (the normalizer still enforces the
   * exact UTF-8 byte limit for multi-byte text).
   */
  content: t.String({ maxLength: MAX_IMPORT_BYTES, },),
  /** Original filename, used to name SillyTavern imports. */
  filename: t.Optional(t.String({ maxLength: 255, },),),
},);

/**
 * @param opts
 * @param prefix
 * @returns the chat-import plugin
 */
export function chatImportRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;

  return new Elysia({ name: "chats-import", },).post(
    `${prefix}/chats/import`,
    async (ctx,) => {
      const c = ctx as Ctx;
      const userId = requireUserId(c,);
      if (typeof userId !== "string") { return userId; }
      if (!can(c.userRole, "chat.create",)) {
        return forbidden(c.t?.("errors.forbidden",) ?? "Forbidden",);
      }

      const body = ctx.body as typeof ChatImportBody.static;
      const parsed = normalizeChatImport(body.content, body.filename,);
      if (!parsed.ok) { return badRequest(parsed.error,); }

      return jsonCreated(await importChat({ database, config, userId, imported: parsed.value, },),);
    },
    {
      body: ChatImportBody,
      response: {
        201: t.Object({
          chatId: t.String(),
          name: t.String(),
          format: t.String(),
          imported: t.Number(),
          skipped: t.Number(),
          warnings: t.Array(t.String(),),
          meta: t.Optional(t.Any(),),
        },),
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        422: ErrorResponse,
      },
      detail: {
        summary: "Import a chat",
        description:
          "Create a chat from a loop-lore JSON export or a SillyTavern JSONL transcript. The chat is owned by the caller; attachment metadata is restored only for assets the caller owns.",
        tags: ["Chats", "Import",],
      },
    },
  );
}

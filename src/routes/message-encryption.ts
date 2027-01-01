// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Message Encryption Routes
 *
 * GET /api/chats/:id/encryption-key
 *   Returns the derived chat encryption key as base64 raw key material.
 *   Used by the frontend to encrypt messages client-side before sending.
 *
 * GET /api/encryption/status
 *   Returns encryption and anonymous mode status.
 */
import { Elysia, } from "elysia";
import { checkChatAccess, } from "../chat/service";
import {
  deriveChatKeyForChat,
  getChatEncryptionLevel,
  getSmk,
  isAnonymousModeEnabled,
  isEncryptionEnabled,
} from "../crypto";
import { getLogger, type Logger, } from "../logger";
import { notFound, } from "../validation/middleware";
import { ErrorResponse, SuccessResponse, } from "../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, requireUserId, } from "./http-utils";
import { type ConfigHandlerOpts, requestAuth, } from "./http-utils/handler-context";

/** */
function log(): Logger {
  return getLogger().child({ module: "routes:message-encryption", },);
}

/**
 * @param opts
 * @param opts.database
 * @param opts.config
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function messageEncryptionRoutes(opts: ConfigHandlerOpts, prefix = "/api",): Elysia {
  return new Elysia()
    .get(`${prefix}/chats/:id/encryption-key`, async (req,) => {
      const userId = requireUserId(req,);
      if (typeof userId !== "string") { return userId; }
      const { userRole, t: tFn, } = requestAuth(req,);
      const params = req.params as { id: string }; // Elysia route param :id
      const chatId = params.id;

      const access = await checkChatAccess(opts.database, chatId, userId, userRole,);
      if (!access.ok) { return notFound("Chat not found",); }

      // Tier gate: this endpoint serves the `standard` tier only. For `at-rest`
      // the server has no chain state (E2E keys live on the client); returning
      // a server-derived key here would leak the server's ability to decrypt.
      // For `none` there is no key to derive. Both reject as 404 so the
      // response is indistinguishable from "no chat access" — an attacker
      // cannot probe tier via this endpoint.
      const encryptionLevel = await getChatEncryptionLevel(opts.database, chatId,);
      if (encryptionLevel !== "standard") { return notFound("Chat not found",); }

      if (!isEncryptionEnabled()) {
        return jsonError({
          message: tFn?.("crypto.encryptionNotEnabled",) ?? "Encryption not enabled on this server",
          status: HttpStatus.NotImplemented,
        },);
      }

      const smk = getSmk();
      if (!smk) {
        return jsonError({
          message: tFn?.("crypto.encryptionNotConfigured",) ?? "Encryption not configured",
          status: HttpStatus.InternalServerError,
        },);
      }

      try {
        const chatKey = await deriveChatKeyForChat(opts.database, chatId, smk,);
        const rawB64 = Buffer.from(chatKey.rawKey,).toString("base64",);

        return jsonResponse({
          keyId: chatKey.keyId,
          rawKey: rawB64,
          algorithm: "AES-GCM",
          length: 256,
        },);
      } catch (error) {
        log().error(`Failed to derive chat key for ${chatId}: ${String(error,)}`,);
        return jsonError({
          message: tFn?.("crypto.encryptionKeyNotFound",) ?? "Failed to get encryption key",
          status: HttpStatus.InternalServerError,
        },);
      }
    }, {
      response: {
        200: SuccessResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        500: ErrorResponse,
        501: ErrorResponse,
      },
      detail: {
        summary: "Get chat encryption key",
        description:
          "Derive and return the encryption key for a specific chat, used for client-side message encryption.",
        tags: ["Messages", "Encryption",],
      },
    },)
    .get(`${prefix}/encryption/status`, () => {
      return jsonResponse({
        encryptionEnabled: isEncryptionEnabled(),
        anonymousMode: isAnonymousModeEnabled(),
      },);
    }, {
      response: {
        200: SuccessResponse,
      },
      detail: {
        summary: "Get encryption status",
        description: "Check whether encryption and anonymous mode are enabled on the server.",
        tags: ["Messages", "Encryption",],
      },
    },);
}

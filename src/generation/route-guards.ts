// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Generation-route guards shared byte-for-byte across the media routes.
 * Callers keep their own byte estimates, asset types and placement in the
 * request pipeline; only the identical refusal logic lives here.
 */

import type { Kysely, } from "kysely";
import { checkChatAccess, } from "../chat/service";
import type { AssetType, } from "../db/enums";
import type { DB, } from "../db/schema";
import { forbiddenResponse, } from "../routes/http-utils/errors";
import { ErrorCode, } from "../routes/http-utils/status";

/** Chat/message linkage fields every media generation body may carry. */
export interface GenerationChatLink {
  /** Chat the generated asset belongs to; linkage requires access. */
  chatId?: string;
  /** Message the generated asset belongs to; its chat is resolved + scoped. */
  messageId?: string;
}

/**
 * Resolve the chat a generated asset will attach to, enforcing the IDOR-write
 * bar shared by the media routes: a linked message must exist and belong to
 * the linked chat, and a linked chat must be visible to the caller.
 * @returns The resolved chat id (undefined when unlinked), or a refusal Response.
 */
export async function resolveGenerationChat(
  database: Kysely<DB>,
  link: GenerationChatLink,
  userId: string,
  userRole?: string | null,
): Promise<string | undefined | Response> {
  let resolvedChatId = link.chatId;
  if (link.messageId) {
    const msg = await database.selectFrom("messages",).select("chat_id",).where("id", "=", link.messageId,)
      .executeTakeFirst();

    if (!msg) { return Response.json({ error: "Message not found", status: 404, }, { status: 404, },); }
    if (resolvedChatId && msg.chat_id !== resolvedChatId) {
      return Response.json({ error: "Message does not belong to chat", status: 400, }, { status: 400, },);
    }

    resolvedChatId = resolvedChatId ?? msg.chat_id;
  }

  if (resolvedChatId) {
    const access = await checkChatAccess(database, resolvedChatId, userId, userRole,);
    if (!access.ok) { return forbiddenResponse(); }
  }

  return resolvedChatId;
}

/** 409 response when a generation was cancelled before its output was persisted. */
export function cancelledGenerationResponse(): Response {
  return Response.json({ error: "Generation cancelled", status: 409, }, { status: 409, },);
}

/**
 * Reject a request body that is not a plain JSON object. Null, arrays and
 * primitives would otherwise reach field reads and throw a 500 before any
 * validation runs.
 * @param body - the raw request body
 * @returns A 400 refusal Response, or undefined when the body is an object.
 */
export function requireObjectBody(body: unknown,): Response | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body,)) {
    return Response.json({ error: "Request body must be a JSON object", status: 400, }, { status: 400, },);
  }

  return undefined;
}

/** Options for the pre-provider storage refusal guard. */
export interface RefuseIfStorageFullOpts {
  database: Kysely<DB>;
  uploadDir: string;
  estimatedBytes: number;
  assetType: AssetType;
}

/**
 * Refuse before a provider call when the projected output cannot fit the
 * hard byte budget. The lazy import keeps the off-by-default path cheap.
 * @returns A refusal Response, or undefined when the write may proceed.
 * @throws Re-throws non-quota failures from the quota engine.
 */
export async function refuseIfStorageFull({
  database,
  uploadDir,
  estimatedBytes,
  assetType,
}: RefuseIfStorageFullOpts,): Promise<Response | undefined> {
  const { assertGenerationFitsStorage, quotaExceededResponse, storageUnavailableResponse, StorageWriteRefusedError, } =
    await import("../federation/storage-quota");

  try {
    await assertGenerationFitsStorage({
      database,
      uploadDir,
      estimatedBytes,
      assetType,
    },);
  } catch (error) {
    if (error instanceof StorageWriteRefusedError) {
      return error.errorCode === ErrorCode.QuotaExceeded
        ? quotaExceededResponse(error,)
        : storageUnavailableResponse(error,);
    }

    throw error;
  }

  return undefined;
}

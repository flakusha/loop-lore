// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /link — attach an existing gallery asset to the current chat (or a message
 * in it) via asset_links, without re-uploading.
 *
 * Flow: validate ownership and target → return a `link-asset` action carrying
 * the resolved target. Nothing is persisted here; the frontend shows a
 * confirm dialog and POSTs `/api/assets/:id/links` (owner-gated) on approval.
 */

import type { Kysely, } from "kysely";
import { AssetLinkEntity, ChatParticipantRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { msg, sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, type SystemMessageDescriptor, } from "./registry";

/** Link target resolved for the frontend confirm action. */
export interface LinkPreview {
  assetId: string;
  filename: string;
  entityType: AssetLinkEntity;
  entityId: string;
}

export type ResolveLinkResult =
  | { ok: true; preview: LinkPreview }
  | { ok: false; error: SystemMessageDescriptor };

/**
 * Validate the asset and link target. Extracted for tests; the command
 * passes the live context, tests pass a test db.
 * @param db
 * @param userId - requesting user (must own the asset or chat)
 * @param chatId - chat the link preview targets
 * @param assetId
 * @param messageId - optional message to scope the link
 * @returns ok preview, or an error result
 */
export async function resolveLinkPreview(
  db: Kysely<DB>,
  userId: string,
  chatId: string,
  assetId: string,
  messageId?: string,
): Promise<ResolveLinkResult> {
  const asset = await db
    .selectFrom("assets",)
    .select(["id", "filename", "owner_id",],)
    .where("id", "=", assetId,)
    .executeTakeFirst();

  if (!asset) { return { ok: false, error: msg("assistant.link.assetNotFound", { assetId, },), }; }
  if (asset.owner_id !== userId) { return { ok: false, error: msg("assistant.link.notOwner",), }; }
  if (messageId !== undefined) {
    const message = await db
      .selectFrom("messages",)
      .select(["id", "chat_id",],)
      .where("id", "=", messageId,)
      .executeTakeFirst();

    if (!message) { return { ok: false, error: msg("assistant.link.messageNotFound", { messageId, },), }; }
    if (message.chat_id !== chatId) {
      return { ok: false, error: msg("assistant.link.differentChat",), };
    }

    return {
      ok: true,
      preview: { assetId, filename: asset.filename, entityType: AssetLinkEntity.Message, entityId: messageId, },
    };
  }

  return {
    ok: true,
    preview: { assetId, filename: asset.filename, entityType: AssetLinkEntity.Chat, entityId: chatId, },
  };
}

registerCommand("link", async (args, ctx,): Promise<CommandResult> => {
  const db = ctx.db;
  if (!db) {
    return sys("assistant.link.noDatabase",);
  }

  const userId = ctx.userId;
  if (!userId) {
    return sys("assistant.link.noUser",);
  }

  const assetId = (args[0] ?? "").trim();
  if (!assetId) {
    return sys("assistant.link.usage",);
  }

  const messageId = (args[1] ?? "").trim() || undefined;
  const resolved = await resolveLinkPreview(db, userId, ctx.chatId, assetId, messageId,);
  if (!resolved.ok) { return sys(resolved.error,); }
  const target = resolved.preview.entityType === AssetLinkEntity.Message
    ? msg("assistant.link.messageTarget", { id: resolved.preview.entityId, },)
    : msg("assistant.link.chatTarget",);

  return sys("assistant.link.preview", { filename: resolved.preview.filename, target, }, {
    action: "link-asset",
    actionPayload: { ...resolved.preview, },
  },);
}, { requiredRole: ChatParticipantRole.Member, capabilities: ["read-chat", "write-asset",], },);

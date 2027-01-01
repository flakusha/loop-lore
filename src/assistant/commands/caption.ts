// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /caption — Generate a caption for the last image in context,
 * or for a specified image message.
 *
 * Usage:
 *   /caption          — Caption the last image in context
 *   /caption <msgId>  — Caption a specific message's image
 */

import { handleImageCaption, } from "../../generation/caption-route";
import { safeResponseJson, } from "../../utils";
import { findLastImageMessage, } from "./find-last-image";
import { msg, sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, type SystemMessageParam, } from "./registry";

registerCommand("caption", async (args, ctx,): Promise<CommandResult> => {
  const target = args[0] || "last";
  const db = ctx.db;
  if (!db) {
    return sys("assistant.caption.noDatabase",);
  }

  let messageId: string | undefined;

  if (target === "last") {
    // Find the most recent message with an attached image (one query).
    const hit = await findLastImageMessage(db, ctx.messages,);
    if (hit) { messageId = hit.messageId; }
  } else {
    // Treat as message ID
    messageId = target;
  }

  if (!messageId) {
    return sys("assistant.caption.noImage",);
  }

  // Get asset IDs for this message
  const linkedAssets = await db
    .selectFrom("asset_links",)
    .innerJoin("assets", "assets.id", "asset_links.asset_id",)
    .where("asset_links.entity_type", "=", "message",)
    .where("asset_links.entity_id", "=", messageId,)
    .where("assets.mime_type", "like", "image/%",)
    .select(["assets.id",],)
    .execute();

  if (linkedAssets.length === 0) {
    return sys("assistant.caption.noAssets", { messageId, },);
  }

  const assetIds = Array.from(linkedAssets, (a,) => a.id,);

  try {
    const response = await handleImageCaption(
      {
        assetIds,
        chatId: ctx.chatId,
        messageId,
      },
      db,
      ctx.userId,
    );

    const body = await safeResponseJson(response,);
    if (typeof body !== "object" || body === null || Array.isArray(body,)) {
      throw new Error("Malformed JSON response",);
    }

    const payload = body as Record<string, unknown>;
    const errorText = typeof payload.error === "string" ? payload.error : undefined;

    if (!response.ok || errorText) {
      return sys("assistant.caption.failed", { reason: errorText ?? msg("assistant.caption.unknownError",), },);
    }

    const rawCaptions = payload.data;
    if (!Array.isArray(rawCaptions,)) {
      throw new Error("Malformed JSON response",);
    }

    const captions: { assetId: string; caption: string }[] = [];
    for (const entry of rawCaptions) {
      if (typeof entry !== "object" || entry === null) {
        throw new Error("Malformed JSON response",);
      }

      const item = entry as Record<string, unknown>;
      if (typeof item.assetId !== "string" || typeof item.caption !== "string") {
        throw new Error("Malformed JSON response",);
      }

      captions.push({ assetId: item.assetId, caption: item.caption, },);
    }

    if (captions.length === 0) {
      return sys("assistant.caption.failed", { reason: msg("assistant.caption.noCaptions",), },);
    }

    // Build caption list — filter captions with content, then format each
    const captionLines: SystemMessageParam[] = [];
    for (const c of captions) {
      if (c.caption) {
        captionLines.push(msg("assistant.caption.captionLine", { id: c.assetId.slice(0, 8,), caption: c.caption, },),);
      }
    }

    const actionPayload = { messageId, assetIds, captions, };
    return captionLines.length > 0
      ? sys("assistant.caption.list", { lines: captionLines, }, { action: "caption-image", actionPayload, },)
      : sys("assistant.caption.none", undefined, { action: "caption-image", actionPayload, },);
  } catch (error) {
    const reason = error instanceof Error ? error.message : msg("assistant.caption.unknownError",);
    return sys("assistant.caption.failed", { reason, },);
  }
}, { capabilities: ["read-chat", "write-asset", "network",], },);

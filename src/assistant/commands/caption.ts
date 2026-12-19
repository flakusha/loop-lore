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
import { type CommandResult, registerCommand, } from "./registry";

registerCommand("caption", async (args, ctx,): Promise<CommandResult> => {
  const target = args[0] || "last";
  const db = ctx.db;
  if (!db) {
    return { systemMessage: "**Caption unavailable:** command context missing database.", handled: true, };
  }

  let messageId: string | undefined;

  if (target === "last") {
    // Find the most recent message with an attached image
    const recentMsgs = ctx.messages ?? [];
    for (const msg of [...recentMsgs,].reverse()) {
      const assets = await db
        .selectFrom("asset_links",)
        .innerJoin("assets", "assets.id", "asset_links.asset_id",)
        .where("asset_links.entity_type", "=", "message",)
        .where("asset_links.entity_id", "=", msg.id,)
        .where("assets.mime_type", "like", "image/%",)
        .select(["assets.id",],)
        .limit(1,)
        .execute();

      if (assets.length > 0) {
        messageId = msg.id;
        break;
      }
    }
  } else {
    // Treat as message ID
    messageId = target;
  }

  if (!messageId) {
    return {
      systemMessage: "No image found to caption. Send an image first, then use /caption.",
      handled: true,
    };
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
    return {
      systemMessage: `No image assets found for message ${messageId}.`,
      handled: true,
    };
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
      return {
        systemMessage: `**Caption generation failed:** ${errorText ?? "Unknown error"}`,
        handled: true,
      };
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
      return {
        systemMessage: "**Caption generation failed:** No captions returned.",
        handled: true,
      };
    }

    // Build caption list — filter captions with content, then format each
    const captionLines: string[] = [];
    for (const c of captions) {
      if (c.caption) { captionLines.push(`**${c.assetId.slice(0, 8,)}:** ${c.caption}`,); }
    }

    const captionList = captionLines.join("\n\n",);

    return {
      systemMessage: captionList
        ? `**Image captions:**\n\n${captionList}`
        : "No captions could be generated for the image.",
      action: "caption-image",
      actionPayload: { messageId, assetIds, captions, },
      handled: true,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    return {
      systemMessage: `**Caption generation failed:** ${msg}`,
      handled: true,
    };
  }
}, { capabilities: ["read-chat", "write-asset", "network",], },);

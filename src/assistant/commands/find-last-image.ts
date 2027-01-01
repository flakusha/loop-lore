// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared last-image lookup for the /caption and /imgedit commands.
 *
 * Resolves the most recent chat message with an attached image asset using
 * ONE joined query over the context window instead of one query per message.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";

/** A context message as delivered to slash-command handlers. */
interface ContextMessage {
  readonly id: string;
}

/** The most recent image message: its id and one attached image asset id. */
export interface LastImageHit {
  readonly messageId: string;
  readonly assetId: string;
}

/**
 * Find the latest image-bearing message, scanning the caller-supplied message
 * list from the end (the same "most recent per ctx order" contract the
 * per-message loop used).
 * @param db
 * @param messages
 * @returns LastImageHit or null
 */
export async function findLastImageMessage(
  db: Kysely<DB>,
  messages: readonly ContextMessage[] | undefined,
): Promise<LastImageHit | null> {
  if (!messages || messages.length === 0) { return null; }

  const rows = await db
    .selectFrom("asset_links",)
    .innerJoin("assets", "assets.id", "asset_links.asset_id",)
    .where("asset_links.entity_type", "=", "message",)
    .where("asset_links.entity_id", "in", Array.from(messages, (m,) => m.id,),)
    .where("assets.mime_type", "like", "image/%",)
    .select(["asset_links.entity_id", "assets.id",],)
    .execute();

  if (rows.length === 0) { return null; }

  const imageByMessage = new Map<string, string>(Array.from(rows, (r,) => [r.entity_id, r.id,] as const,),);

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!;
    const assetId = imageByMessage.get(msg.id,);
    if (assetId !== undefined) {
      return { messageId: msg.id, assetId, };
    }
  }

  return null;
}

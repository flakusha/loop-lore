// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Attachment restore for a normalized chat import: link restorable
 * attachments as message asset links and write each message's attachment
 * JSON in batched statements.
 */
import { type Insertable, type Kysely, sql, } from "kysely";
import type { ImportedMessage, } from "../../chat/import/types";
import { AssetLinkEntity, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { safeJsonStringify, } from "../../utils";

export type AttachmentMeta = NonNullable<ImportedMessage["attachments"]>[number];

/**
 * Rows per multi-row `asset_links` insert. Four bound columns per row keeps
 * even a full chunk far under SQLite's bind-variable limit.
 */
const ASSET_LINK_INSERT_CHUNK = 500;

/**
 * Messages per batched `attachments` CASE update. Two bound values per
 * message keeps even a full chunk far under SQLite's bind-variable limit.
 */
const ATTACHMENT_UPDATE_CHUNK = 100;

/**
 * Link every restorable attachment of the import in one pass.
 *
 * Per message, duplicate asset ids collapse to their first metadata entry and
 * foreign or missing ids are dropped (they surface as warnings). Surviving
 * links go in as chunked multi-row `asset_links` inserts, and each message's
 * attachment JSON is written exactly once.
 * @param database - transaction handle
 * @param work - message ids paired with the attachment metadata carried by the file
 * @param ownedAssetIds - assets that exist and belong to the importing user
 * @returns how many distinct attachments could not be restored
 */
export async function restoreAttachments(
  database: Kysely<DB>,
  work: { messageId: string; attachments: AttachmentMeta[] }[],
  ownedAssetIds: Set<string>,
): Promise<number> {
  let unrestored = 0;
  const links: Insertable<DB["asset_links"]>[] = [];
  const attachmentJson: { messageId: string; json: string }[] = [];

  for (const { messageId, attachments, } of work) {
    const unique = new Map<string, AttachmentMeta>();
    for (const attachment of attachments) {
      if (!unique.has(attachment.assetId,)) { unique.set(attachment.assetId, attachment,); }
    }

    const candidates = [...unique.values(),];
    const owned = candidates.filter((a,) => ownedAssetIds.has(a.assetId,));
    unrestored += candidates.length - owned.length;
    if (owned.length === 0) { continue; }

    const attachData = owned.map((a, i,) => ({
      assetId: a.assetId,
      order: a.order ?? i,
      caption: a.caption ?? "",
      label: a.label ?? "message-attachment",
    }));

    for (const a of attachData) {
      links.push({
        asset_id: a.assetId,
        entity_type: AssetLinkEntity.Message,
        entity_id: messageId,
        label: a.label,
      },);
    }

    const serialized = safeJsonStringify(attachData,);
    attachmentJson.push({ messageId, json: serialized.ok ? serialized.value : "[]", },);
  }

  for (let i = 0; i < links.length; i += ASSET_LINK_INSERT_CHUNK) {
    await database.insertInto("asset_links",).values(links.slice(i, i + ASSET_LINK_INSERT_CHUNK,),).execute();
  }

  for (let i = 0; i < attachmentJson.length; i += ATTACHMENT_UPDATE_CHUNK) {
    const chunk = attachmentJson.slice(i, i + ATTACHMENT_UPDATE_CHUNK,);
    const cases = sql.join(
      chunk.map(({ messageId, json, },) => sql`when ${messageId} then ${json}`),
      sql` `,
    );

    await database
      .updateTable("messages",)
      .set({ attachments: sql`case id ${cases} end`, },)
      .where(
        "id",
        "in",
        chunk.map(({ messageId, },) => messageId),
      )
      .execute();
  }

  return unrestored;
}

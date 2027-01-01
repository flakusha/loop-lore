// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import { Buffer, } from "node:buffer";
import { createAsset, } from "../../assets/service";
import { detectAssetType, } from "../../assets/service/detect";
import { linkAsset, } from "../../assets/service/links";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { prepareContentStorage, } from "../../routes/messages/post";
import { safeJsonStringify, } from "../../utils";
import { attachmentSupport, } from "./attachment-support";

const { asRecord, safeJsonParse, } = attachmentSupport;

async function recordProvenanceTag(
  database: Kysely<DB>,
  assetId: string,
  ownerId: string,
  original: { fileId?: string; hash?: string | null; basename: string },
): Promise<void> {
  // Provenance is recorded as a tag row (source=openwebui). Details are carried in
  // structured, non-secret fields (basename/id/hash) — never base64.
  const safeBasename = original.basename.replaceAll(/[\r\n\t]/g, " ",).slice(0, 120,);
  const detail = [
    "openwebui",
    original.fileId ? `file:${original.fileId}` : null,
    original.hash ? `hash:${original.hash.slice(0, 64,)}` : null,
    `name:${safeBasename}`,
  ].filter(Boolean,).join("|",);

  // Keep it simple: one source marker tag. Ignore duplicates.
  try {
    await database
      .insertInto("asset_tags",)
      .values({
        id: `at-${assetId}-owui`,
        asset_id: assetId,
        tag: "openwebui",
        scope: "global",
        owner_id: ownerId,
        source: "openwebui",
      },)
      .onConflict((oc,) => oc.doNothing())
      .execute();
  } catch {
    // Tag insert is best-effort provenance; asset import itself already succeeded.
  }

  // Also store a detail tag when it fits. This makes id/hash/basename queryable.
  try {
    await database
      .insertInto("asset_tags",)
      .values({
        id: `at-${assetId}-owui-meta`,
        asset_id: assetId,
        tag: detail.slice(0, 200,),
        scope: "global",
        owner_id: ownerId,
        source: "openwebui",
      },)
      .onConflict((oc,) => oc.doNothing())
      .execute();
  } catch {
    // Best-effort.
  }
}

async function createImageAsset(params: {
  database: Kysely<DB>;
  uploadDir: string;
  ownerId: string;
  filename: string;
  buffer: Buffer;
  mime: string;
  provenance: { fileId?: string; hash?: string | null; basename: string };
},): Promise<{ assetId: string; duplicate: boolean }> {
  const { database, uploadDir, ownerId, filename, buffer, mime, provenance, } = params;
  const result = await createAsset({
    database,
    uploadDir,
    input: {
      ownerId,
      filename,
      mimeType: mime,
      assetType: detectAssetType(mime,),
      sizeBytes: buffer.length,
      buffer,
      altText: `Imported from OpenWebUI: ${provenance.basename}`.slice(0, 500,),
    },
  },);

  await recordProvenanceTag(database, result.asset.id, ownerId, provenance,);
  return { assetId: result.asset.id, duplicate: result.duplicate, };
}

async function upsertMessageAttachmentsJson(params: {
  database: Kysely<DB>;
  messageId: string;
  assetIds: string[];
},): Promise<void> {
  const { database, messageId, assetIds, } = params;
  if (assetIds.length === 0) { return; }
  const row = await database
    .selectFrom("messages",)
    .select(["attachments",],)
    .where("id", "=", messageId,)
    .executeTakeFirst();

  if (!row) { return; }

  const existing = (() => {
    const parsed = safeJsonParse(row.attachments,);
    if (!Array.isArray(parsed,)) { return [] as Array<Record<string, unknown>>; }
    return parsed.filter((v,) => asRecord(v,) !== null) as Array<Record<string, unknown>>;
  })();

  const seen = new Set<string>();
  const merged: Array<{ assetId: string; order: number; caption: string; label: string }> = [];
  for (const item of existing) {
    const assetId = typeof item.assetId === "string" ? item.assetId : null;
    if (!assetId || seen.has(assetId,)) { continue; }
    seen.add(assetId,);
    merged.push({
      assetId,
      order: typeof item.order === "number" ? item.order : merged.length,
      caption: typeof item.caption === "string" ? item.caption : "",
      label: typeof item.label === "string" ? item.label : "message-attachment",
    },);
  }

  for (const assetId of assetIds) {
    if (seen.has(assetId,)) { continue; }
    seen.add(assetId,);
    merged.push({ assetId, order: merged.length, caption: "", label: "message-attachment", },);
  }

  const attachmentsJson = safeJsonStringify(merged,);
  if (!attachmentsJson.ok) { throw attachmentsJson.error; }

  await database
    .updateTable("messages",)
    .set({ attachments: attachmentsJson.value, },)
    .where("id", "=", messageId,)
    .execute();
}

async function attachAssetsToMessage(params: {
  database: Kysely<DB>;
  messageId: string;
  assetIds: string[];
},): Promise<void> {
  const { database, messageId, assetIds, } = params;
  const unique = [...new Set(assetIds,),];
  for (const assetId of unique) {
    await linkAsset({
      database,
      assetId,
      link: { entityType: "message", entityId: messageId, label: "message-attachment", },
    },);
  }

  await upsertMessageAttachmentsJson({ database, messageId, assetIds: unique, },);
}

async function updateMessageContent(params: {
  database: Kysely<DB>;
  config: Config;
  chatId: string;
  messageId: string;
  content: string;
},): Promise<void> {
  const { database, config, chatId, messageId, content, } = params;
  const row = await database
    .selectFrom("messages",)
    .select(["actor_id",],)
    .where("id", "=", messageId,)
    .executeTakeFirst();

  if (!row) { return; }

  const stored = await prepareContentStorage(database, config, chatId, row.actor_id, content,);
  await database
    .updateTable("messages",)
    .set({
      content: stored.storedContent,
      key_id: stored.storedKeyId,
      content_plaintext: stored.storedPlaintext,
      content_encoding: stored.contentEncoding,
    },)
    .where("id", "=", messageId,)
    .execute();
}

// Internal asset-pipeline bundle consumed by the relink entry point.
export const attachmentAssets = {
  attachAssetsToMessage,
  createImageAsset,
  updateMessageContent,
};

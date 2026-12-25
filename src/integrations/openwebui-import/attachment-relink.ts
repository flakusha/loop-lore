// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Buffer, } from "node:buffer";
import fs from "node:fs";
import path from "node:path";
import { attachmentAssets, } from "./attachment-assets";
import { attachmentSupport, decodeDataImageUrl, } from "./attachment-support";
import type { OpenWebUiAttachmentRelinkResult, RelinkOpenWebUiAttachmentsParams, } from "./attachment-types";
import { resolvePathWithinRoot, } from "./redaction";
import { openReadOnlySqlite, } from "./source-reader";

const {
  MAX_INLINE_BASE64_BYTES,
  MAX_UPLOAD_BYTES,
  extractDataImageUrlsFromContent,
  extractDataImageUrlsFromFilesJson,
  readChatFiles,
  readChatMessages,
  readFileRowMeta,
  readFilesByIds,
  replaceDataUrls,
  sniffImageMime,
} = attachmentSupport;

const { attachAssetsToMessage, createImageAsset, updateMessageContent, } = attachmentAssets;

export async function relinkOpenWebUiAttachments(
  params: RelinkOpenWebUiAttachmentsParams,
): Promise<OpenWebUiAttachmentRelinkResult> {
  const {
    database,
    config,
    uploadDir,
    userId,
    chatId,
    sourceRoot,
    snapshotPath,
    sourceChatId,
    messageIdBySourceId,
  } = params;

  const idMap = messageIdBySourceId instanceof Map
    ? new Map(messageIdBySourceId,)
    : new Map(Object.entries(messageIdBySourceId,),);

  const warnings: string[] = [];
  const assetIdBySourceFileId: Record<string, string> = {};
  let importedAssets = 0;
  let linkedAttachments = 0;
  let skipped = 0;

  const db = openReadOnlySqlite(snapshotPath,);
  try {
    // 1) Upload files referenced by chat_file rows.
    const chatFiles = readChatFiles(db, sourceChatId,);
    const fileIds = [...new Set(chatFiles.map((r,) => r.file_id),),];
    const filesById = readFilesByIds(db, fileIds,);

    for (const row of chatFiles) {
      const file = filesById.get(row.file_id,);
      if (!file) {
        skipped += 1;
        warnings.push(`OpenWebUI file row missing for chat_file.file_id=${row.file_id}`,);
        continue;
      }

      const meta = readFileRowMeta(file.meta,);
      const declaredMime = meta.contentType ?? null;
      const declaredName = meta.name ?? file.filename ??
        (file.path ? path.posix.basename(file.path.replaceAll("\\", "/",),) : `file-${file.id}`);

      const basename = path.posix.basename(declaredName.replaceAll("\\", "/",),) || "upload";

      if (!file.path) {
        skipped += 1;
        warnings.push(`OpenWebUI file ${file.id} has no path; skipped`,);
        continue;
      }

      let resolvedPath: string;
      try {
        // file.path is resolved relative to source root and confined by realpath under source root.
        const rel = file.path.replace(/^\/+/, "",);
        resolvedPath = resolvePathWithinRoot(sourceRoot, rel,);
      } catch {
        skipped += 1;
        warnings.push(`OpenWebUI file ${file.id} path blocked (outside source root)`,);
        continue;
      }

      let buffer: Buffer;
      try {
        const stat = fs.statSync(resolvedPath,);
        if (!stat.isFile()) {
          skipped += 1;
          warnings.push(`OpenWebUI file ${file.id} is not a regular file; skipped`,);
          continue;
        }

        if (stat.size > MAX_UPLOAD_BYTES) {
          skipped += 1;
          warnings.push(`OpenWebUI file ${file.id} exceeded size cap; skipped`,);
          continue;
        }

        buffer = fs.readFileSync(resolvedPath,);
      } catch {
        skipped += 1;
        warnings.push(`OpenWebUI file ${file.id} could not be read; skipped`,);
        continue;
      }

      if (buffer.length > MAX_UPLOAD_BYTES) {
        skipped += 1;
        warnings.push(`OpenWebUI file ${file.id} exceeded size cap; skipped`,);
        continue;
      }

      const mime = sniffImageMime(buffer, declaredMime,);
      if (!mime) {
        skipped += 1;
        warnings.push(`OpenWebUI file ${file.id} is not an allowed image; skipped`,);
        continue;
      }

      const created = await createImageAsset({
        database,
        uploadDir,
        ownerId: userId,
        filename: basename,
        buffer,
        mime,
        provenance: { fileId: file.id, hash: file.hash, basename, },
      },);

      assetIdBySourceFileId[file.id] = created.assetId;
      if (!created.duplicate) { importedAssets += 1; }

      const targetMessageId = row.message_id ? idMap.get(row.message_id,) ?? null : null;
      if (targetMessageId) {
        await attachAssetsToMessage({ database, messageId: targetMessageId, assetIds: [created.assetId,], },);
        linkedAttachments += 1;
      } else if (row.message_id) {
        warnings.push(
          `OpenWebUI file ${file.id} message ${row.message_id} has no imported message mapping; asset imported unlinked`,
        );
      }
    }

    // 2) Inline base64 images from chat_message rows.
    const messages = readChatMessages(db, sourceChatId,);
    for (const message of messages) {
      const targetMessageId = idMap.get(message.id,);
      if (!targetMessageId) { continue; }

      const candidates = [
        ...extractDataImageUrlsFromFilesJson(message.files,),
        ...extractDataImageUrlsFromContent(message.content,),
      ];

      if (candidates.length === 0) { continue; }

      const uniqueCandidates = [...new Set(candidates,),];
      const replacements = new Map<string, string>();
      const createdAssetIds: string[] = [];

      for (const [index, dataUrl,] of uniqueCandidates.entries()) {
        const decoded = decodeDataImageUrl(dataUrl, MAX_INLINE_BASE64_BYTES,);
        if (!decoded.ok) {
          skipped += 1;
          warnings.push(`OpenWebUI inline image in message ${message.id} skipped: ${decoded.reason}`,);
          continue;
        }

        const ext = decoded.value.mime === "image/jpeg"
          ? "jpg"
          : (decoded.value.mime.split("/",)[1] ?? "img");

        const basename = `openwebui-inline-${message.id}-${index + 1}.${ext}`;
        const created = await createImageAsset({
          database,
          uploadDir,
          ownerId: userId,
          filename: basename,
          buffer: decoded.value.bytes,
          mime: decoded.value.mime,
          provenance: { fileId: `inline:${message.id}:${index + 1}`, hash: null, basename, },
        },);

        if (!created.duplicate) { importedAssets += 1; }
        createdAssetIds.push(created.assetId,);
        replacements.set(dataUrl, `[imported image: ${created.assetId}]`,);
      }

      if (createdAssetIds.length > 0) {
        await attachAssetsToMessage({ database, messageId: targetMessageId, assetIds: createdAssetIds, },);
        linkedAttachments += createdAssetIds.length;
      }

      if (replacements.size > 0) {
        const sourceContent = message.content ?? "";
        const cleaned = replaceDataUrls(sourceContent, replacements,).trim();
        const nextContent = cleaned.length > 0 ? cleaned : "[imported image attachment]";
        await updateMessageContent({
          database,
          config,
          chatId,
          messageId: targetMessageId,
          content: nextContent,
        },);
      }
    }
  } finally {
    db.close(false,);
  }

  // Deduplicate warnings while preserving order.
  const seenWarnings = new Set<string>();
  const uniqueWarnings = warnings.filter((w,) => {
    if (seenWarnings.has(w,)) { return false; }
    seenWarnings.add(w,);
    return true;
  },);

  return {
    importedAssets,
    linkedAttachments,
    skipped,
    warnings: uniqueWarnings,
    assetIdBySourceFileId,
  };
}

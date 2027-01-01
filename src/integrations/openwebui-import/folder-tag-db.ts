// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { folderTagSupport, } from "./folder-tag-support";
import type {
  ChatRow,
  ExtractOpenWebUiFoldersAndTagsOptions,
  FolderRow,
  OpenWebUiChatFolderProvenance,
  OpenWebUiChatTagLink,
  OpenWebUiFolderTagExtraction,
  OpenWebUiImportedFolder,
  OpenWebUiImportedTag,
  TagRow,
} from "./folder-tag-types";

/**
 * Extract OpenWebUI folders/tags/chat-tag links from a read-only OpenWebUI DB snapshot.
 *
 * Pure/read-only: never writes to source or loop-lore DB. Deterministic/idempotent output.
 * Sensitive folder.data.system_prompt is preserved only as inert provenance (never applied).
 */
export function extractOpenWebUiFoldersAndTagsFromDb(
  db: Database,
  opts: ExtractOpenWebUiFoldersAndTagsOptions = {},
): OpenWebUiFolderTagExtraction {
  const { parseFolderInertData, buildFolderPath, compareStrings, normalizeTagKey, } = folderTagSupport;
  const warnings: string[] = [];

  const { folders: folderRows, tags: tagRows, chatTags: resourceTagRows, chats: chatRows, } = folderTagSupport
    .readFolderTagInputs(db, opts.userId,);

  const folderById = new Map<string, FolderRow>();
  for (const row of folderRows) {
    if (folderById.has(row.id,)) {
      warnings.push(`OpenWebUI duplicate folder id '${row.id}' ignored.`,);
      continue;
    }

    folderById.set(row.id, row,);
  }

  const chatById = new Map<string, ChatRow>();
  for (const row of chatRows) {
    chatById.set(row.id, row,);
  }

  // ---- folders (deterministic) ----
  const folders: OpenWebUiImportedFolder[] = [...folderById.values(),]
    .map((row,) => {
      const inertData = parseFolderInertData(row.dataRaw,);
      return {
        sourceFolderId: row.id,
        name: row.name,
        parentSourceFolderId: row.parentId,
        path: buildFolderPath(row.id, folderById, warnings,),
        inertData,
      };
    },)
    .sort((a, b,) => compareStrings(a.path, b.path,) || compareStrings(a.sourceFolderId, b.sourceFolderId,));

  // ---- tags: normalize case/trim, dedupe by key ----
  const tagBySourceId = new Map<string, TagRow>();
  for (const row of tagRows) {
    tagBySourceId.set(row.id, row,);
  }

  const tagByKey = new Map<string, OpenWebUiImportedTag>();
  const sourceTagIdToKey = new Map<string, string>();

  const sortedTagRows = [...tagRows,].sort((a, b,) => {
    const ka = normalizeTagKey(a.name,);
    const kb = normalizeTagKey(b.name,);
    return compareStrings(ka, kb,) || compareStrings(a.name.trim(), b.name.trim(),) || compareStrings(a.id, b.id,);
  },);

  for (const row of sortedTagRows) {
    const trimmed = row.name.trim();
    const key = normalizeTagKey(row.name,);
    if (!key) {
      warnings.push(`OpenWebUI tag '${row.id}' has empty name; skipped.`,);
      continue;
    }

    sourceTagIdToKey.set(row.id, key,);

    const existing = tagByKey.get(key,);
    if (!existing) {
      tagByKey.set(key, {
        key,
        name: trimmed || row.name,
        sourceTagIds: [row.id,],
      },);

      continue;
    }

    if (!existing.sourceTagIds.includes(row.id,)) {
      existing.sourceTagIds.push(row.id,);
      existing.sourceTagIds.sort(compareStrings,);
    }
  }

  const tags = [...tagByKey.values(),].sort((a, b,) => compareStrings(a.key, b.key,));

  // ---- chat-tag links (resource_type=chat only), dedupe, warn on orphans ----
  const linkSeen = new Set<string>();
  const chatTagLinks: OpenWebUiChatTagLink[] = [];

  const sortedLinks = [...resourceTagRows,].sort((a, b,) =>
    compareStrings(a.resourceId, b.resourceId,) || compareStrings(a.tagId, b.tagId,)
  );

  for (const row of sortedLinks) {
    const tagRow = tagBySourceId.get(row.tagId,);
    let key = sourceTagIdToKey.get(row.tagId,);
    let name: string | null = key ? (tagByKey.get(key,)?.name ?? null) : null;

    // Orphan tag ref: keep the association as provenance using a deterministic orphan key.
    if (!tagRow || !key || !name) {
      const fallbackKey = `orphan-tag:${row.tagId.toLowerCase()}`;
      warnings.push(
        `OpenWebUI chat-tag link references missing tag '${row.tagId}' for chat '${row.resourceId}'; kept as orphan tag key '${fallbackKey}'.`,
      );

      key = fallbackKey;
      name = row.tagId;
      // Ensure an orphan tag entry exists deterministically.
      if (!tagByKey.has(key,)) {
        const orphanTag: OpenWebUiImportedTag = { key, name, sourceTagIds: [row.tagId,], };
        tagByKey.set(key, orphanTag,);
        tags.push(orphanTag,);
        tags.sort((a, b,) => compareStrings(a.key, b.key,));
      }

      sourceTagIdToKey.set(row.tagId, key,);
    }

    if (chatRows.length > 0 && !chatById.has(row.resourceId,)) {
      warnings.push(`OpenWebUI chat-tag link references missing chat '${row.resourceId}' (tag '${row.tagId}').`,);
    }

    const dedupeKey = `${row.resourceId}\u0000${key}`;
    if (linkSeen.has(dedupeKey,)) { continue; }
    linkSeen.add(dedupeKey,);
    chatTagLinks.push({
      sourceChatId: row.resourceId,
      tagKey: key,
      tagName: name,
    },);
  }

  chatTagLinks.sort((a, b,) => compareStrings(a.sourceChatId, b.sourceChatId,) || compareStrings(a.tagKey, b.tagKey,));

  // ---- per-chat provenance (folder + tags) ----
  const provenanceByChatId = new Map<string, OpenWebUiChatFolderProvenance>();

  function ensureProv(sourceChatId: string,): OpenWebUiChatFolderProvenance {
    let p = provenanceByChatId.get(sourceChatId,);
    if (!p) {
      p = { sourceChatId, folder: null, tagKeys: [], tagNames: [], };
      provenanceByChatId.set(sourceChatId, p,);
    }

    return p;
  }

  // Folder provenance from chats.
  for (const chat of chatRows) {
    if (!chat.folderId) { continue; }
    const folder = folderById.get(chat.folderId,);
    if (!folder) {
      warnings.push(`OpenWebUI chat '${chat.id}' references missing folder '${chat.folderId}'.`,);
      const p = ensureProv(chat.id,);
      p.folder = {
        sourceFolderId: chat.folderId,
        name: chat.folderId,
        path: chat.folderId,
      };

      continue;
    }

    const extractedFolder = folders.find((f,) => f.sourceFolderId === folder.id);
    const p = ensureProv(chat.id,);
    p.folder = {
      sourceFolderId: folder.id,
      name: folder.name,
      path: extractedFolder?.path ?? buildFolderPath(folder.id, folderById, warnings,),
    };
  }

  // Tag provenance from links.
  for (const link of chatTagLinks) {
    const p = ensureProv(link.sourceChatId,);
    if (!p.tagKeys.includes(link.tagKey,)) {
      p.tagKeys.push(link.tagKey,);
      p.tagNames.push(link.tagName,);
    }
  }

  // Deterministic ordering of per-chat provenance.
  const chatProvenance = [...provenanceByChatId.values(),]
    .map((p,) => {
      // ensure tag arrays are sorted by key (they should be already, but keep stable)
      const pairs = p.tagKeys.map((k, i,) => ({ key: k, name: p.tagNames[i] ?? k, }))
        .sort((a, b,) => compareStrings(a.key, b.key,));

      return {
        sourceChatId: p.sourceChatId,
        folder: p.folder,
        tagKeys: pairs.map((x,) => x.key),
        tagNames: pairs.map((x,) => x.name),
      };
    },)
    .sort((a, b,) => compareStrings(a.sourceChatId, b.sourceChatId,));

  // De-dup warnings while preserving first-seen order (deterministic).
  const seenWarnings = new Set<string>();
  const uniqWarnings: string[] = [];
  for (const w of warnings) {
    if (seenWarnings.has(w,)) { continue; }
    seenWarnings.add(w,);
    uniqWarnings.push(w,);
  }

  // Ensure orphan tags are deterministically sorted in final output.
  const finalTags = [...tagByKey.values(),].sort((a, b,) => compareStrings(a.key, b.key,));

  return {
    tags: finalTags,
    chatTagLinks,
    folders,
    chatProvenance,
    warnings: uniqWarnings,
  };
}

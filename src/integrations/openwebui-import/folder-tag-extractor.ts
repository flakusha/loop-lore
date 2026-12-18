// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { jsonParseOr, } from "../../utils";
import { openReadOnlySqlite, readOpenWebUiSource, } from "./source-reader";
import type { OpenWebUiSourceManifest, ReadOpenWebUiSourceOptions, } from "./types";

export interface OpenWebUiFolderInertData {
  /** Present when folder.data.system_prompt was set. INERT - never auto-applied (S5 boundary). */
  systemPrompt: string | null;
  /** Folder-default model ids from OpenWebUI (provenance only, inert). */
  modelIds: string[];
}

export interface OpenWebUiImportedFolder {
  /** Deterministic source OpenWebUI folder id. */
  sourceFolderId: string;
  name: string;
  parentSourceFolderId: string | null;
  /** Full folder path from root, e.g. "Parent/Child". */
  path: string;
  /**
   * Inert OpenWebUI folder payload. MUST NOT be auto-applied.
   * Sensitive/system-prompt content is preserved only as opt-in provenance (S5 boundary).
   */
  inertData: OpenWebUiFolderInertData;
}

export interface OpenWebUiImportedTag {
  /** Deterministic normalized key (trimmed + lowercased). */
  key: string;
  /** Canonical display name (deterministic: first by normalized-key/name/id sort, case-preserved). */
  name: string;
  /** Source OpenWebUI tag ids mapped to this normalized tag (deterministic order). */
  sourceTagIds: string[];
}

export interface OpenWebUiChatTagLink {
  /** Source OpenWebUI chat id. */
  sourceChatId: string;
  /** Normalized tag key. */
  tagKey: string;
  /** Canonical tag display name. */
  tagName: string;
}

export interface OpenWebUiChatFolderProvenance {
  sourceChatId: string;
  folder: {
    sourceFolderId: string;
    name: string;
    path: string;
  } | null;
  tagKeys: string[];
  tagNames: string[];
}

export interface OpenWebUiFolderTagExtraction {
  tags: OpenWebUiImportedTag[];
  chatTagLinks: OpenWebUiChatTagLink[];
  folders: OpenWebUiImportedFolder[];
  /** Per-chat provenance for chats that have a folder assignment or any chat tag link. */
  chatProvenance: OpenWebUiChatFolderTagProvenance[];
  warnings: string[];
}

export interface ExtractOpenWebUiFoldersAndTagsOptions {
  /** Optional: limit to a single OpenWebUI user_id. */
  userId?: string;
}

export interface ReadOpenWebUiFoldersAndTagsResult extends OpenWebUiFolderTagExtraction {
  manifest: OpenWebUiSourceManifest;
  sourceRoot: string;
  snapshotPath: string;
  cleanup: () => void;
}

interface FolderRow {
  id: string;
  parentId: string | null;
  name: string;
  userId: string | null;
  dataRaw: string | null;
}

interface TagRow {
  id: string;
  name: string;
  userId: string | null;
}

interface ResourceTagRow {
  resourceType: string;
  resourceId: string;
  tagId: string;
  userId: string | null;
}

interface ChatRow {
  id: string;
  folderId: string | null;
}

function asTrimmedString(value: unknown,): string | null {
  if (typeof value !== "string") { return null; }
  const t = value.trim();
  return t ? t : null;
}

function asString(value: unknown,): string | null {
  return typeof value === "string" ? value : null;
}

function parseJsonColumn(value: string | null | undefined,): unknown {
  if (typeof value !== "string" || !value.trim()) { return null; }

  return jsonParseOr<unknown>(value, null,);
}

function hasTable(db: Database, table: string,): boolean {
  const row = db.query<{ name: string }, [string,]>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name = ? LIMIT 1",
  ).get(table,);

  return !!row;
}

function tableColumns(db: Database, table: string,): Set<string> {
  if (!hasTable(db, table,)) { return new Set(); }
  const rows = db.query<{ name: string }, []>(`PRAGMA table_info('${table.replaceAll("'", "''",)}')`,).all();
  return new Set(rows.map((r,) => r.name),);
}

function normalizeTagKey(name: string,): string {
  return name.trim().toLowerCase();
}

function readFolders(db: Database, userId?: string,): FolderRow[] {
  const cols = tableColumns(db, "folder",);
  if (cols.size === 0 || !cols.has("id",)) { return []; }

  const selectId = "id";
  const selectParent = cols.has("parent_id",) ? "parent_id AS parentId" : "NULL AS parentId";
  const selectName = cols.has("name",) ? "name" : "'' AS name";
  const selectUser = cols.has("user_id",) ? "user_id AS userId" : "NULL AS userId";
  const selectData = cols.has("data",) ? "data AS dataRaw" : "NULL AS dataRaw";

  const where: string[] = [];
  const params: string[] = [];
  if (userId && cols.has("user_id",)) {
    where.push("user_id = ?",);
    params.push(userId,);
  }

  const sql = `SELECT ${selectId} AS id, ${selectParent}, ${selectName} AS name, ${selectUser}, ${selectData}
    FROM folder${where.length ? ` WHERE ${where.join(" AND ",)}` : ""} ORDER BY id ASC`;

  const rows = db.query<Record<string, unknown>, string[]>(sql,).all(...params,);

  const out: FolderRow[] = [];
  for (const row of rows) {
    const id = asTrimmedString(row.id,);
    if (!id) { continue; }
    out.push({
      id,
      parentId: asTrimmedString(row.parentId,) ?? null,
      name: asString(row.name,) ?? "",
      userId: asTrimmedString(row.userId,) ?? null,
      dataRaw: asString(row.dataRaw,) ?? null,
    },);
  }

  return out;
}

function readTags(db: Database, userId?: string,): TagRow[] {
  const cols = tableColumns(db, "tag",);
  if (cols.size === 0 || !cols.has("id",)) { return []; }

  const selectName = cols.has("name",) ? "name" : "'' AS name";
  const selectUser = cols.has("user_id",) ? "user_id AS userId" : "NULL AS userId";
  const where: string[] = [];
  const params: string[] = [];
  if (userId && cols.has("user_id",)) {
    where.push("user_id = ?",);
    params.push(userId,);
  }

  const sql = `SELECT id, ${selectName} AS name, ${selectUser} FROM tag${
    where.length ? ` WHERE ${where.join(" AND ",)}` : ""
  } ORDER BY id ASC`;

  const rows = db.query<Record<string, unknown>, string[]>(sql,).all(...params,);

  const out: TagRow[] = [];
  for (const row of rows) {
    const id = asTrimmedString(row.id,);
    if (!id) { continue; }
    out.push({
      id,
      name: asString(row.name,) ?? "",
      userId: asTrimmedString(row.userId,) ?? null,
    },);
  }

  return out;
}

function readChatResourceTags(db: Database, userId?: string,): ResourceTagRow[] {
  const cols = tableColumns(db, "resource_tag",);
  if (cols.size === 0) { return []; }
  if (!cols.has("resource_id",) || !cols.has("tag_id",)) { return []; }

  const selectType = cols.has("resource_type",) ? "resource_type AS resourceType" : "'chat' AS resourceType";
  const selectUser = cols.has("user_id",) ? "user_id AS userId" : "NULL AS userId";
  const where: string[] = [];
  const params: string[] = [];

  // Import resource_type=chat tag associations only.
  if (cols.has("resource_type",)) {
    where.push("resource_type = 'chat'",);
  }

  if (userId && cols.has("user_id",)) {
    where.push("user_id = ?",);
    params.push(userId,);
  }

  const sql = `SELECT ${selectType}, resource_id AS resourceId, tag_id AS tagId, ${selectUser}
    FROM resource_tag${where.length ? ` WHERE ${where.join(" AND ",)}` : ""}
    ORDER BY resource_id ASC, tag_id ASC`;

  const rows = db.query<Record<string, unknown>, string[]>(sql,).all(...params,);

  const out: ResourceTagRow[] = [];
  for (const row of rows) {
    const resourceType = (asTrimmedString(row.resourceType,) ?? "chat").toLowerCase();
    if (resourceType !== "chat") { continue; }
    const resourceId = asTrimmedString(row.resourceId,);
    const tagId = asTrimmedString(row.tagId,);
    if (!resourceId || !tagId) { continue; }
    out.push({
      resourceType,
      resourceId,
      tagId,
      userId: asTrimmedString(row.userId,) ?? null,
    },);
  }

  return out;
}

function readChats(db: Database,): ChatRow[] {
  const cols = tableColumns(db, "chat",);
  if (cols.size === 0 || !cols.has("id",)) { return []; }
  const selectFolder = cols.has("folder_id",) ? "folder_id AS folderId" : "NULL AS folderId";
  const rows = db.query<Record<string, unknown>, []>(`SELECT id, ${selectFolder} FROM chat ORDER BY id ASC`,).all();

  const out: ChatRow[] = [];
  for (const row of rows) {
    const id = asTrimmedString(row.id,);
    if (!id) { continue; }
    out.push({
      id,
      folderId: asTrimmedString(row.folderId,) ?? null,
    },);
  }

  return out;
}

function parseFolderInertData(dataRaw: string | null,): OpenWebUiFolderInertData {
  const parsed = parseJsonColumn(dataRaw,);
  const obj = parsed && typeof parsed === "object" && !Array.isArray(parsed,)
    ? parsed as Record<string, unknown>
    : null;

  const systemPrompt = obj && typeof obj.system_prompt === "string" ? obj.system_prompt : null;
  const modelIds = obj && Array.isArray(obj.model_ids,)
    ? obj.model_ids.filter((v,): v is string => typeof v === "string" && v.trim().length > 0)
    : [];

  return { systemPrompt, modelIds, };
}

function buildFolderPath(
  folderId: string,
  byId: Map<string, FolderRow>,
  warnings: string[],
): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  let currentId: string | null = folderId;

  while (currentId) {
    if (seen.has(currentId,)) {
      warnings.push(`OpenWebUI folder cycle detected at '${currentId}'; path truncated.`,);
      break;
    }

    seen.add(currentId,);

    const row = byId.get(currentId,);
    if (!row) {
      // Missing ancestor: keep the id as a terminal marker for provenance.
      parts.push(currentId,);
      break;
    }

    const name = row.name.trim() || row.id;
    parts.push(name,);

    const parentId = row.parentId;
    if (!parentId) { break; }
    if (!byId.has(parentId,)) {
      warnings.push(`OpenWebUI folder '${row.id}' references missing parent folder '${parentId}'.`,);
      parts.push(parentId,);
      break;
    }

    currentId = parentId;
  }

  parts.reverse();
  return parts.join("/",);
}

function compareStrings(a: string, b: string,): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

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
  const warnings: string[] = [];

  const folderRows = readFolders(db, opts.userId,);
  const tagRows = readTags(db, opts.userId,);
  const resourceTagRows = readChatResourceTags(db, opts.userId,);
  const chatRows = readChats(db,);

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
  const provenanceByChatId = new Map<string, OpenWebUiChatFolderTagProvenance>();

  function ensureProv(sourceChatId: string,): OpenWebUiChatFolderTagProvenance {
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

/**
 * Extract folders/tags from a read-only snapshot DB path.
 */
export function extractOpenWebUiFoldersAndTagsFromSnapshot(
  snapshotPath: string,
  opts: ExtractOpenWebUiFoldersAndTagsOptions = {},
): OpenWebUiFolderTagExtraction {
  const db = openReadOnlySqlite(snapshotPath,);
  try {
    return extractOpenWebUiFoldersAndTagsFromDb(db, opts,);
  } finally {
    db.close();
  }
}

/**
 * Extract folders/tags from either an open read-only Database or a snapshot path.
 * (Convenience form named in the S4 ticket.)
 */
export function extractOpenWebUiFoldersAndTags(
  source: Database | string,
  opts: ExtractOpenWebUiFoldersAndTagsOptions = {},
): OpenWebUiFolderTagExtraction {
  if (typeof source === "string") {
    return extractOpenWebUiFoldersAndTagsFromSnapshot(source, opts,);
  }

  return extractOpenWebUiFoldersAndTagsFromDb(source, opts,);
}

/**
 * Snapshot an OpenWebUI source and extract folders/tags/chat-tag links.
 *
 * Caller must invoke `cleanup()` when done with the returned snapshot.
 * @throws {OpenWebUiImportError} When source validation, snapshotting, or database open/read fails.
 */
export function readOpenWebUiFoldersAndTags(
  sourceRootInput: string,
  opts: ReadOpenWebUiSourceOptions & ExtractOpenWebUiFoldersAndTagsOptions = {},
): ReadOpenWebUiFoldersAndTagsResult {
  const source = readOpenWebUiSource(sourceRootInput, opts,);
  let db: Database | null = null;
  try {
    db = openReadOnlySqlite(source.snapshotPath,);
    const extracted = extractOpenWebUiFoldersAndTagsFromDb(db, opts,);
    return {
      ...extracted,
      manifest: source.manifest,
      sourceRoot: source.sourceRoot,
      snapshotPath: source.snapshotPath,
      cleanup: source.cleanup,
    };
  } catch (error) {
    try {
      db?.close();
    } catch { /* ignore secondary close failure */ }

    source.cleanup();
    throw error;
  } finally {
    try {
      db?.close();
    } catch { /* already closed */ }
  }
}

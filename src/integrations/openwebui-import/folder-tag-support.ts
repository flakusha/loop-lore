// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { jsonParseOr, } from "../../utils";
import type {
  ChatRow,
  FolderRow,
  OpenWebUiFolderInertData,
  ResourceTagRow,
  TagRow,
} from "./folder-tag-types";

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

function readFolderTagInputs(db: Database, userId?: string,) {
  return {
    folders: readFolders(db, userId,),
    tags: readTags(db, userId,),
    chatTags: readChatResourceTags(db, userId,),
    chats: readChats(db,),
  };
}

/** Internal helpers shared across the folded-out folder/tag extractor modules. */
export const folderTagSupport = {
  readFolderTagInputs,
  parseFolderInertData,
  buildFolderPath,
  compareStrings,
  normalizeTagKey,
};

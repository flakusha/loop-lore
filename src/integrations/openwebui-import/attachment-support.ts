// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Database, } from "bun:sqlite";
import { Buffer, } from "node:buffer";
import { mimeFromBytes, } from "../../assets/service/detect";
import { jsonParseOr, safeJsonStringify, } from "../../utils";
import type { ChatFileRow, ChatMessageRow, FileRow, InlineImage, } from "./attachment-types";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_INLINE_BASE64_BYTES = 10 * 1024 * 1024;

const IMAGE_MIME_ALLOW: Record<string, true> = {
  "image/png": true,
  "image/jpeg": true,
  "image/gif": true,
  "image/webp": true,
  "image/avif": true,
  "image/bmp": true,
};

function safeJsonParse(value: string | null,): unknown {
  if (!value) { return null; }
  return jsonParseOr<unknown>(value, null,);
}

function asRecord(value: unknown,): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value,)) { return null; }
  return value as Record<string, unknown>;
}

function normalizeMime(mime: string,): string {
  return mime.trim().toLowerCase();
}

function isAllowedImageMime(mime: string,): boolean {
  return IMAGE_MIME_ALLOW[normalizeMime(mime,)] === true;
}

function sniffImageMime(buffer: Buffer, declared?: string | null,): string | null {
  const sniffed = mimeFromBytes(new Uint8Array(buffer,),);
  if (sniffed && isAllowedImageMime(sniffed,)) { return sniffed; }
  const decl = declared ? normalizeMime(declared,) : "";
  if (decl && isAllowedImageMime(decl,)) {
    // Trust declared only when it is an allowed image type and bytes are not a known-bad mismatch.
    if (!sniffed) { return decl; }
    // If bytes indicate a different known type, reject the mismatch.
    if (sniffed !== decl) { return null; }
    return decl;
  }

  return null;
}

function parseDataImageUrl(url: string,): { mime: string; payload: string } | null {
  const match = /^data:([^,]+),(.*)$/is.exec(url,);
  if (!match) { return null; }
  const meta = match[1] ?? "";
  const payload = match[2] ?? "";
  const parts = meta.split(";",).map((p,) => p.trim());
  const mime = normalizeMime(parts[0] ?? "",);
  const hasBase64 = parts.some((p,) => p.toLowerCase() === "base64");
  if (!hasBase64) { return null; }
  if (!mime.startsWith("image/",)) { return null; }
  return { mime, payload, };
}

function estimateBase64Bytes(payload: string,): number {
  const clean = payload.replaceAll(/\s+/g, "",);
  const padding = clean.endsWith("==",) ? 2 : clean.endsWith("=",) ? 1 : 0;
  return Math.floor((clean.length * 3) / 4,) - padding;
}

export function decodeDataImageUrl(
  url: string,
  maxBytes: number,
): { ok: true; value: InlineImage } | { ok: false; reason: string } {
  const parsed = parseDataImageUrl(url,);
  if (!parsed) { return { ok: false, reason: "not a base64 image data URL", }; }
  if (!isAllowedImageMime(parsed.mime,)) {
    return { ok: false, reason: `unsupported image MIME (${parsed.mime || "missing"})`, };
  }

  const payload = parsed.payload.replaceAll(/\s+/g, "",);
  if (payload.length === 0) { return { ok: false, reason: "empty base64 payload", }; }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload,)) { return { ok: false, reason: "malformed base64 payload", }; }

  const estimated = estimateBase64Bytes(payload,);
  if (estimated > maxBytes) { return { ok: false, reason: `inline image exceeds size cap (${estimated} bytes)`, }; }

  let bytes: Buffer;
  try {
    bytes = Buffer.from(payload, "base64",);
  } catch {
    return { ok: false, reason: "malformed base64 payload", };
  }

  if (bytes.length === 0) { return { ok: false, reason: "empty decoded image", }; }
  if (bytes.length > maxBytes) {
    return {
      ok: false,
      reason: `inline image exceeds size cap (${bytes.length} bytes)`,
    };
  }

  // Re-encode check catches non-canonical garbage that Buffer may silently ignore.
  const canonical = bytes.toString("base64",).replaceAll(/=+$/g, "",);
  const normalized = payload.replaceAll(/=+$/g, "",);
  if (canonical !== normalized) {
    return { ok: false, reason: "malformed base64 payload", };
  }

  const sniffed = sniffImageMime(bytes, parsed.mime,);
  if (!sniffed) { return { ok: false, reason: "decoded data is not an allowed image", }; }

  return { ok: true, value: { dataUrl: url, mime: sniffed, bytes, }, };
}

function readFileRowMeta(meta: string | null,): { contentType?: string; size?: number; name?: string } {
  const rec = asRecord(safeJsonParse(meta,),);
  if (!rec) { return {}; }
  const contentType = typeof rec.content_type === "string" ? rec.content_type : undefined;
  const name = typeof rec.name === "string" ? rec.name : undefined;
  const size = typeof rec.size === "number" && Number.isFinite(rec.size,) ? rec.size : undefined;
  return { contentType, size, name, };
}

function listTableColumns(db: Database, table: string,): Set<string> {
  try {
    const tableJson = safeJsonStringify(table,);
    if (!tableJson.ok) { return new Set(); }
    const rows = db.prepare(`PRAGMA table_info(${tableJson.value})`,).all() as Array<{ name: string }>;
    return new Set(rows.map((r,) => r.name),);
  } catch {
    return new Set();
  }
}

function hasTable(db: Database, table: string,): boolean {
  const row = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1",).get(table,) as
    | { 1: number }
    | undefined;

  return Boolean(row,);
}

function readChatFiles(db: Database, sourceChatId: string,): ChatFileRow[] {
  if (!hasTable(db, "chat_file",)) { return []; }
  const cols = listTableColumns(db, "chat_file",);
  if (!cols.has("file_id",) || !cols.has("chat_id",)) { return []; }
  const hasMessageId = cols.has("message_id",);
  const sql = hasMessageId
    ? "SELECT file_id, message_id FROM chat_file WHERE chat_id = ?"
    : "SELECT file_id, NULL as message_id FROM chat_file WHERE chat_id = ?";

  const rows = db.prepare(sql,).all(sourceChatId,) as Array<Record<string, unknown>>;
  return rows.map((row,) => ({
    file_id: String(row.file_id ?? "",),
    message_id: typeof row.message_id === "string" ? row.message_id : null,
  })).filter((row,) => row.file_id.length > 0);
}

function readFilesByIds(db: Database, fileIds: string[],): Map<string, FileRow> {
  const out = new Map<string, FileRow>();
  if (fileIds.length === 0 || !hasTable(db, "file",)) { return out; }
  const cols = listTableColumns(db, "file",);
  if (!cols.has("id",)) { return out; }
  const select = [
    "id",
    cols.has("filename",) ? "filename" : "NULL as filename",
    cols.has("path",) ? "path" : "NULL as path",
    cols.has("meta",) ? "meta" : "NULL as meta",
    cols.has("hash",) ? "hash" : "NULL as hash",
  ].join(", ",);

  const placeholders = fileIds.map(() => "?").join(", ",);
  const rows = db.prepare(`SELECT ${select} FROM file WHERE id IN (${placeholders})`,).all(...fileIds,) as Array<
    Record<string, unknown>
  >;

  for (const row of rows) {
    const id = String(row.id ?? "",);
    if (!id) { continue; }
    out.set(id, {
      id,
      filename: typeof row.filename === "string" ? row.filename : null,
      path: typeof row.path === "string" ? row.path : null,
      meta: typeof row.meta === "string" ? row.meta : null,
      hash: typeof row.hash === "string" ? row.hash : null,
    },);
  }

  return out;
}

function readChatMessages(db: Database, sourceChatId: string,): ChatMessageRow[] {
  if (!hasTable(db, "chat_message",)) { return []; }
  const cols = listTableColumns(db, "chat_message",);
  if (!cols.has("id",) || !cols.has("chat_id",)) { return []; }
  const select = [
    "id",
    cols.has("content",) ? "content" : "NULL as content",
    cols.has("files",) ? "files" : "NULL as files",
  ].join(", ",);

  const rows = db.prepare(`SELECT ${select} FROM chat_message WHERE chat_id = ?`,).all(sourceChatId,) as Array<
    Record<string, unknown>
  >;

  return rows.map((row,) => ({
    id: String(row.id ?? "",),
    content: typeof row.content === "string" ? row.content : null,
    files: typeof row.files === "string" ? row.files : null,
  })).filter((row,) => row.id.length > 0);
}

function extractDataImageUrlsFromFilesJson(filesJson: string | null,): string[] {
  const parsed = safeJsonParse(filesJson,);
  if (!Array.isArray(parsed,)) { return []; }
  const out: string[] = [];
  for (const item of parsed) {
    const rec = asRecord(item,);
    if (!rec) { continue; }
    const url = typeof rec.url === "string" ? rec.url : null;
    if (url && url.toLowerCase().startsWith("data:image/",)) { out.push(url,); }
  }

  return out;
}

function extractDataImageUrlsFromContent(content: string | null,): string[] {
  if (!content) { return []; }
  // Find data:image/...;base64,... tokens. Stop at whitespace, quotes, or closing paren/bracket.
  const re = /data:image\/[a-z0-9.+-]+(?:;[a-z0-9=.+-]+)*;base64,[A-Za-z0-9+/=\s]+/gi;
  const matches = content.match(re,) ?? [];
  return matches.map((m,) => m.trim()).filter((m,) => m.length > 0);
}

function replaceDataUrls(content: string, replacements: ReadonlyMap<string, string>,): string {
  let out = content;
  for (const [dataUrl, replacement,] of replacements) {
    out = out.split(dataUrl,).join(replacement,);
  }

  return out;
}

// Internal helper bundle shared by the asset and relink modules.
export const attachmentSupport = {
  MAX_INLINE_BASE64_BYTES,
  MAX_UPLOAD_BYTES,
  asRecord,
  extractDataImageUrlsFromContent,
  extractDataImageUrlsFromFilesJson,
  hasTable,
  listTableColumns,
  readChatFiles,
  readChatMessages,
  readFileRowMeta,
  readFilesByIds,
  replaceDataUrls,
  safeJsonParse,
  sniffImageMime,
};

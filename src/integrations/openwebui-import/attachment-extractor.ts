// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Import OpenWebUI uploads and inline base64 images as loop-lore assets.
 *
 * Reads the OpenWebUI snapshot (read-only) for file/chat_file rows and
 * chat_message inline images, creates assets owned by the importing user,
 * links them to imported messages, and strips oversized inline blobs from
 * stored message content.
 */
import type { Database, } from "bun:sqlite";
import type { Kysely, } from "kysely";
import { Buffer, } from "node:buffer";
import fs from "node:fs";
import path from "node:path";
import { createAsset, } from "../../assets/service";
import { detectAssetType, mimeFromBytes, } from "../../assets/service/detect";
import { linkAsset, } from "../../assets/service/links";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { prepareContentStorage, } from "../../routes/messages/post";
import { jsonParseOr, safeJsonStringify, } from "../../utils";
import { resolvePathWithinRoot, } from "./redaction";
import { openReadOnlySqlite, } from "./source-reader";

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_INLINE_BASE64_BYTES = 10 * 1024 * 1024;

const IMAGE_MIME_ALLOW: Record<string, true> = {
  "image/png": true,
  "image/jpeg": true,
  "image/gif": true,
  "image/webp": true,
  "image/avif": true,
  "image/bmp": true,
};

export interface RelinkOpenWebUiAttachmentsParams {
  database: Kysely<DB>;
  config: Config;
  uploadDir: string;
  userId: string;
  chatId: string;
  /** Real source root (unredacted) from S0. */
  sourceRoot: string;
  /** Real snapshot DB path (unredacted) from S0. */
  snapshotPath: string;
  /** OpenWebUI chat id being imported. */
  sourceChatId: string;
  /** OpenWebUI chat_message.id -> created loop-lore message.id. */
  messageIdBySourceId: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
}

export interface OpenWebUiAttachmentRelinkResult {
  importedAssets: number;
  linkedAttachments: number;
  skipped: number;
  warnings: string[];
  /** source file id -> created/existing asset id */
  assetIdBySourceFileId: Record<string, string>;
}

interface FileRow {
  id: string;
  filename: string | null;
  path: string | null;
  meta: string | null;
  hash: string | null;
}

interface ChatFileRow {
  file_id: string;
  message_id: string | null;
}

interface ChatMessageRow {
  id: string;
  content: string | null;
  files: string | null;
}

interface InlineImage {
  dataUrl: string;
  mime: string;
  bytes: Buffer;
}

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

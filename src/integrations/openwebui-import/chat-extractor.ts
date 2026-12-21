// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 509
// Cohesive single-source extractor: schema detect, chat/message row mapping and snapshot/DB readers share types; sibling splits (folder-tag/memory-note) already separate other sources.

import { Database, } from "bun:sqlite";
import { finalizeMessages, type PendingMessage, } from "../../chat/import/timestamps";
import type { ImportedChat, } from "../../chat/import/types";
import { ChatMode, ChatType, MessageRole, MessageVisibility, } from "../../db/enums";
import { isRecord, safeJsonParse, } from "../../utils";
import { defaultRedactHomePath, OpenWebUiImportError, redactHomePath, redactManifestPaths, } from "./redaction";
import {
  collectOpenWebUiCounts,
  countOpenWebUiSkippedSecrets,
  detectOpenWebUiSchema,
  openReadOnlySqlite,
  snapshotOpenWebUiDb,
} from "./source-reader";
import type { OpenWebUiSourceManifest, ReadOpenWebUiSourceOptions, } from "./types";

const OPENWEBUI_UNSUPPORTED_BLOCK_WARNING = "OpenWebUI reasoning/function_call blocks were ignored.";
const OPENWEBUI_MODEL_PROVENANCE_WARNING =
  "OpenWebUI model ids are preserved as message provenance, not as loop-lore model config.";

const STATUS_WARNING = "Message status is not in the export; messages are stored as confirmed.";

export interface ExtractOpenWebUiChatsOptions {
  /** If provided, only extract these chat ids (deterministic order preserved by source id). */
  chatIds?: readonly string[];
}

export interface OpenWebUiChatExtraction {
  /** Extracted chats in deterministic (source chat id asc) order. */
  chats: ImportedChat[];
  /** Source-level warnings (not per-chat). */
  warnings: string[];
}

export interface ReadOpenWebUiChatsResult extends OpenWebUiChatExtraction {
  manifest: OpenWebUiSourceManifest;
  /** Real (unredacted) source root path. */
  sourceRoot: string;
  /** Real (unredacted) snapshot DB path. */
  snapshotPath: string;
  cleanup: () => void;
}

interface ChatRow {
  id: string;
  title: string | null;
  chat: string | null;
  current_message_id: string | null;
  created_at: number | null;
  updated_at: number | null;
}

interface ChatMessageRow {
  id: string;
  chat_id: string;
  role: string | null;
  parent_id: string | null;
  content: string | null;
  output: string | null;
  model_id: string | null;
  created_at: number | null;
}

interface MsgRecord {
  id: string;
  role: string | null;
  parentId: string | null;
  content: unknown;
  output: unknown;
  modelId: string | null;
  timestamp: unknown;
}

function stringField(value: unknown,): string | null {
  return typeof value === "string" ? value : null;
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") { return value; }
  }

  return null;
}

function parseJsonColumn(value: string | null | undefined,): unknown {
  if (typeof value !== "string") { return null; }
  const trimmed = value.trim();
  if (trimmed === "") { return null; }
  const parsed = safeJsonParse<unknown>(trimmed,);
  if (parsed.ok) { return parsed.value; }
  // Legacy/plain-text fallback: treat as raw string content.
  return value;
}

/** @returns message content text and whether unsupported blocks were seen. */
function readMessageContent(value: unknown,): { content: string | null; sawUnsupportedBlock: boolean } {
  if (typeof value === "string") { return { content: value, sawUnsupportedBlock: false, }; }
  if (Array.isArray(value,)) {
    let sawUnsupportedBlock = false;
    const parts: string[] = [];
    for (const block of value) {
      if (typeof block === "string") {
        parts.push(block,);
        continue;
      }

      if (!isRecord(block,)) {
        sawUnsupportedBlock = true;
        continue;
      }

      const type = stringField(block.type,);
      if (type === "reasoning" || type === "function_call" || type === "function_call_output") {
        sawUnsupportedBlock = true;
        continue;
      }

      if (type === "text" || type === "message" || type === null) {
        const text = stringField(block.text,) ?? stringField(block.content,);
        if (text !== null) {
          parts.push(text,);
          continue;
        }
      }

      sawUnsupportedBlock = true;
    }

    if (parts.length > 0) { return { content: parts.join("",), sawUnsupportedBlock, }; }
    return { content: null, sawUnsupportedBlock, };
  }

  if (isRecord(value,)) {
    const text = stringField(value.text,) ?? stringField(value.content,);
    if (text !== null) { return { content: text, sawUnsupportedBlock: false, }; }
  }

  return { content: null, sawUnsupportedBlock: false, };
}

/** @returns a normalized role, or null when the row should be skipped. */
function normalizeRole(roleRaw: unknown,): { role: MessageRole; isUser: boolean } | null {
  if (typeof roleRaw !== "string" || roleRaw.trim() === "") { return null; }
  const role = roleRaw.trim().toLowerCase();
  if (role === "user") { return { role: MessageRole.User, isUser: true, }; }
  if (role === "assistant") { return { role: MessageRole.Assistant, isUser: false, }; }
  if (role === "system") { return { role: MessageRole.System, isUser: false, }; }
  return null;
}

function timestampValue(value: unknown,): number {
  if (typeof value === "number" && Number.isFinite(value,)) { return value; }
  return Number.POSITIVE_INFINITY;
}

function compareRecordsByCreatedThenId(a: MsgRecord, b: MsgRecord,): number {
  const d = timestampValue(a.timestamp,) - timestampValue(b.timestamp,);
  if (d !== 0) { return d; }
  return a.id.localeCompare(b.id,);
}

function compareRecordsByLatestThenId(a: MsgRecord, b: MsgRecord,): number {
  const d = timestampValue(b.timestamp,) - timestampValue(a.timestamp,);
  if (d !== 0) { return d; }
  return a.id.localeCompare(b.id,);
}

function tableColumns(db: Database, table: string,): Set<string> {
  const rows = db.query<{ name: string }, []>(`PRAGMA table_info("${table.replace(/"/g, '""',)}")`,).all();
  return new Set(rows.map((r,) => r.name),);
}

function readChatRows(db: Database, chatIds?: readonly string[],): ChatRow[] {
  const cols = tableColumns(db, "chat",);
  if (cols.size === 0) {
    throw new OpenWebUiImportError("OpenWebUI source is missing required chat table",);
  }

  const hasChatBlob = cols.has("chat",);
  const hasCurrent = cols.has("current_message_id",);
  const hasCreated = cols.has("created_at",);
  const hasUpdated = cols.has("updated_at",);
  const hasTitle = cols.has("title",);

  const select = [
    "id",
    hasTitle ? "title" : "NULL AS title",
    hasChatBlob ? "chat" : "NULL AS chat",
    hasCurrent ? "current_message_id" : "NULL AS current_message_id",
    hasCreated ? "created_at" : "NULL AS created_at",
    hasUpdated ? "updated_at" : "NULL AS updated_at",
  ].join(", ",);

  if (chatIds && chatIds.length > 0) {
    const unique = [...new Set(chatIds,),].sort((a, b,) => a.localeCompare(b,));
    const placeholders = unique.map(() => "?").join(", ",);
    return db
      .query<ChatRow, string[]>(`SELECT ${select} FROM chat WHERE id IN (${placeholders}) ORDER BY id ASC`,)
      .all(...unique,);
  }

  return db.query<ChatRow, []>(`SELECT ${select} FROM chat ORDER BY id ASC`,).all();
}

function readChatMessageRows(db: Database, chatId: string,): ChatMessageRow[] {
  const cols = tableColumns(db, "chat_message",);
  const hasOutput = cols.has("output",);
  const hasModelId = cols.has("model_id",);
  const hasParentId = cols.has("parent_id",);
  const hasCreated = cols.has("created_at",);
  const hasRole = cols.has("role",);
  const hasContent = cols.has("content",);

  const select = [
    "id",
    "chat_id",
    hasRole ? "role" : "NULL AS role",
    hasParentId ? "parent_id" : "NULL AS parent_id",
    hasContent ? "content" : "NULL AS content",
    hasOutput ? "output" : "NULL AS output",
    hasModelId ? "model_id" : "NULL AS model_id",
    hasCreated ? "created_at" : "NULL AS created_at",
  ].join(", ",);

  return db
    .query<ChatMessageRow, [string,]>(`SELECT ${select} FROM chat_message WHERE chat_id = ? ORDER BY id ASC`,)
    .all(chatId,);
}

function messageRowsToRecords(rows: ChatMessageRow[],): MsgRecord[] {
  const out: MsgRecord[] = [];
  for (const row of rows) {
    if (typeof row.id !== "string" || row.id.trim() === "") { continue; }
    out.push({
      id: row.id,
      role: row.role,
      parentId: typeof row.parent_id === "string" && row.parent_id.trim() !== "" ? row.parent_id : null,
      content: parseJsonColumn(row.content,),
      output: parseJsonColumn(row.output,),
      modelId: typeof row.model_id === "string" && row.model_id.trim() !== "" ? row.model_id : null,
      timestamp: row.created_at,
    },);
  }

  return out;
}

function recordFromBlobEntry(id: string, entry: Record<string, unknown>,): MsgRecord {
  return {
    id,
    role: stringField(entry.role,),
    parentId: firstString(entry.parentId, entry.parent_id,),
    content: entry.content,
    output: entry.output ?? null,
    modelId: firstString(entry.modelId, entry.model_id, entry.model,),
    timestamp: entry.timestamp ?? entry.created_at ?? entry.createdAt ?? entry.ts ?? null,
  };
}

function blobToRecords(chatBlob: string | null,): { records: MsgRecord[]; currentId: string | null } {
  if (typeof chatBlob !== "string" || chatBlob.trim() === "") { return { records: [], currentId: null, }; }
  const parsed = safeJsonParse<unknown>(chatBlob,);
  if (!parsed.ok || !isRecord(parsed.value,)) { return { records: [], currentId: null, }; }
  const root = parsed.value;

  const history = isRecord(root.history,) ? root.history : null;
  const messages = history && isRecord(history.messages,) ? history.messages : null;
  const out: MsgRecord[] = [];

  if (messages) {
    for (const [key, value,] of Object.entries(messages,)) {
      if (!isRecord(value,)) { continue; }
      const id = stringField(value.id,) ?? key;
      if (id.trim() === "") { continue; }
      out.push(recordFromBlobEntry(id, value,),);
    }
  } else if (Array.isArray(root.messages,)) {
    for (let i = 0; i < root.messages.length; i += 1) {
      const value = root.messages[i];
      if (!isRecord(value,)) { continue; }
      const id = stringField(value.id,) ?? `__index_${i}`;
      out.push(recordFromBlobEntry(id, value,),);
    }
  }

  const currentId = firstString(history ? history.currentId : null, root.currentId,);
  return { records: out, currentId, };
}

function walkAncestry(byId: Map<string, MsgRecord>, leafId: string,): string[] {
  const path: string[] = [];
  const seen = new Set<string>();
  let cur: string | null = leafId;
  while (cur !== null && !seen.has(cur,)) {
    seen.add(cur,);
    path.push(cur,);
    const entry = byId.get(cur,);
    const parent = entry?.parentId ?? null;
    cur = parent !== null && byId.has(parent,) ? parent : null;
  }

  path.reverse();
  return path;
}

function deterministicRootToLatestPath(records: MsgRecord[], byId: Map<string, MsgRecord>,): string[] {
  const children = new Map<string, MsgRecord[]>();
  const roots: MsgRecord[] = [];
  for (const record of records) {
    const parent = record.parentId;
    if (parent !== null && byId.has(parent,) && parent !== record.id) {
      const list = children.get(parent,) ?? [];
      list.push(record,);
      children.set(parent, list,);
    } else {
      roots.push(record,);
    }
  }

  const sortedRoots = [...roots,].sort(compareRecordsByCreatedThenId,);
  let cur = sortedRoots[0] ?? null;
  const ids: string[] = [];
  const seen = new Set<string>();
  while (cur !== null && !seen.has(cur.id,)) {
    seen.add(cur.id,);
    ids.push(cur.id,);
    const kids = (children.get(cur.id,) ?? []).filter((k,) => !seen.has(k.id,));
    kids.sort(compareRecordsByLatestThenId,);
    cur = kids[0] ?? null;
  }

  return ids;
}

function selectActivePath(
  records: MsgRecord[],
  currentMessageId: string | null,
): { ids: string[]; warning: string | null } {
  const byId = new Map<string, MsgRecord>();
  for (const r of records) { byId.set(r.id, r,); }

  if (currentMessageId && byId.has(currentMessageId,)) {
    return { ids: walkAncestry(byId, currentMessageId,), warning: null, };
  }

  const hasParentLinks = records.some((r,) => r.parentId !== null && byId.has(r.parentId,) && r.parentId !== r.id);
  if (!hasParentLinks) {
    const sorted = [...records,].sort(compareRecordsByCreatedThenId,);
    return {
      ids: sorted.map((r,) => r.id),
      warning: "OpenWebUI current_message_id was missing; imported messages in chronological order.",
    };
  }

  const childIds = new Set<string>();
  for (const r of records) {
    if (r.parentId !== null && byId.has(r.parentId,) && r.parentId !== r.id) { childIds.add(r.parentId,); }
  }

  const leaves = records.filter((r,) => !childIds.has(r.id,));
  const assistantUserLeaves = leaves.filter((r,) => {
    const role = typeof r.role === "string" ? r.role.trim().toLowerCase() : "";
    return role === "assistant" || role === "user";
  },);

  const leafPool = (assistantUserLeaves.length > 0 ? assistantUserLeaves : leaves).sort(compareRecordsByLatestThenId,);
  const pickedLeaf = leafPool[0] ?? null;
  if (pickedLeaf) {
    return {
      ids: walkAncestry(byId, pickedLeaf.id,),
      warning: "OpenWebUI current_message_id was missing; imported active leaf by latest assistant/user timestamp.",
    };
  }

  return {
    ids: deterministicRootToLatestPath(records, byId,),
    warning: "OpenWebUI current_message_id was missing; imported a deterministic root-to-latest leaf path.",
  };
}

/**
 * Repair the output parent graph in place: duplicate source ids keep the
 * last entry, dangling/self parents become root, and cycles break at the
 * link that would revisit an already-seen id (seen-guard point).
 * @param pending - pending messages about to be finalized
 * @returns the number of parent links repaired
 */
function repairOpenWebUiParentGraph(pending: PendingMessage[],): number {
  const lastIndexBySourceId = new Map<string, number>();
  pending.forEach((message, index,) => {
    if (typeof message.sourceId === "string" && message.sourceId !== "") {
      lastIndexBySourceId.set(message.sourceId, index,);
    }
  },);

  const kept = pending.filter((message, index,) =>
    typeof message.sourceId !== "string" || message.sourceId === "" ||
    lastIndexBySourceId.get(message.sourceId,) === index
  );

  pending.splice(0, pending.length, ...kept,);

  const outputIds = new Set(
    pending.map((m,) => m.sourceId).filter((id,): id is string => typeof id === "string" && id !== ""),
  );

  let repairs = 0;
  for (const message of pending) {
    if (message.parentId != null && (message.parentId === message.sourceId || !outputIds.has(message.parentId,))) {
      message.parentId = null;
      repairs += 1;
    }
  }

  const bySourceId = new Map(
    pending.filter((m,) => typeof m.sourceId === "string" && m.sourceId !== "").map((m,) => [m.sourceId!, m,]),
  );

  for (let i = pending.length - 1; i >= 0; i -= 1) {
    const start = pending[i]!;
    if (typeof start.sourceId !== "string" || start.sourceId === "") { continue; }
    const seen = new Set<string>([start.sourceId,],);
    let node = start;
    while (node.parentId != null) {
      const parentId = node.parentId;
      if (seen.has(parentId,)) {
        node.parentId = null;
        repairs += 1;
        break;
      }

      seen.add(parentId,);
      const parent = bySourceId.get(parentId,);
      if (!parent) { break; }
      node = parent;
    }
  }

  return repairs;
}

function buildImportedChat(
  chat: ChatRow,
  records: MsgRecord[],
  currentMessageId: string | null,
  sourceLabel: "chat_message" | "legacy_blob",
): ImportedChat {
  const { ids, warning: pathWarning, } = selectActivePath(records, currentMessageId,);
  const byId = new Map<string, MsgRecord>();
  for (const record of records) { byId.set(record.id, record,); }

  const ordered: MsgRecord[] = [];
  for (const id of ids) {
    const rec = byId.get(id,);
    if (rec) { ordered.push(rec,); }
  }

  const pending: PendingMessage[] = [];
  let skipped = 0;
  let emptyRoleSkipped = 0;
  let sawUnsupportedBlock = false;
  const modelIds = new Set<string>();

  for (const rec of ordered) {
    const roleInfo = normalizeRole(rec.role,);
    if (roleInfo === null) {
      skipped += 1;
      if (typeof rec.role !== "string" || rec.role.trim() === "") { emptyRoleSkipped += 1; }
      continue;
    }

    const contentResult = readMessageContent(rec.content,);
    const outputHasUnsupported = Array.isArray(rec.output,) && rec.output.some((block,) => {
      if (!isRecord(block,)) { return false; }
      const t = stringField(block.type,);
      return t === "reasoning" || t === "function_call" || t === "function_call_output";
    },);

    if (contentResult.sawUnsupportedBlock || outputHasUnsupported) { sawUnsupportedBlock = true; }
    if (contentResult.content === null) {
      skipped += 1;
      continue;
    }

    if (rec.modelId !== null) { modelIds.add(rec.modelId,); }

    pending.push({
      role: roleInfo.role,
      speaker: roleInfo.isUser ? "User" : (rec.modelId ?? "Assistant"),
      isUser: roleInfo.isUser,
      content: contentResult.content,
      timestamp: rec.timestamp,
      visibility: MessageVisibility.Visible,
      sourceId: rec.id,
      parentId: rec.parentId,
      modelId: rec.modelId,
      tokenCount: null,
    },);
  }

  const parentRepairs = repairOpenWebUiParentGraph(pending,);
  const duplicateIds = records.length - new Set(records.map((r,) => r.id),).size;

  const warnings: string[] = [];
  warnings.push(`OpenWebUI source chat id: ${chat.id} (${sourceLabel})`,);
  if (pathWarning) { warnings.push(pathWarning,); }
  if (duplicateIds > 0) { warnings.push(`${duplicateIds} duplicate message id(s) were overwritten (last wins).`,); }
  if (parentRepairs > 0) {
    warnings.push(
      `${parentRepairs} message parent link(s) were repaired (missing, self, or cyclic parents set to root).`,
    );
  }

  if (emptyRoleSkipped > 0) { warnings.push(`${emptyRoleSkipped} message(s) with an empty role were skipped.`,); }
  if (sawUnsupportedBlock) { warnings.push(OPENWEBUI_UNSUPPORTED_BLOCK_WARNING,); }
  if (modelIds.size > 0) {
    const sample = [...modelIds,].sort((a, b,) => a.localeCompare(b,)).slice(0, 5,).join(", ",);
    const suffix = modelIds.size > 5 ? ` (+${modelIds.size - 5} more)` : "";
    warnings.push(`${OPENWEBUI_MODEL_PROVENANCE_WARNING} (${sample}${suffix})`,);
  }

  warnings.push(STATUS_WARNING,);

  return {
    format: "openwebui",
    name: (typeof chat.title === "string" && chat.title.trim() !== "") ? chat.title : "Imported chat",
    type: ChatType.Direct,
    mode: ChatMode.Direct,
    authorNote: null,
    messages: finalizeMessages(pending,),
    skipped,
    warnings,
  };
}

/**
 * Extract OpenWebUI chats/messages from a read-only OpenWebUI DB snapshot.
 *
 * Prefers normalized `chat_message` rows when present for a chat; falls back to
 * legacy embedded `chat.chat.history.messages/currentId` blob when rows are absent.
 *
 * @throws {OpenWebUiImportError} When the source is missing required chat structure.
 */
export function extractOpenWebUiChats(
  db: Database,
  opts: ExtractOpenWebUiChatsOptions = {},
): OpenWebUiChatExtraction {
  const chats = readChatRows(db, opts.chatIds,);
  const hasChatMessageTable = (() => {
    const row = db
      .query<{ name: string }, [string,]>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",)
      .get("chat_message",);

    if (row?.name !== "chat_message") { return false; }
    const cols = tableColumns(db, "chat_message",);
    return cols.has("id",) && cols.has("chat_id",) && cols.has("content",);
  })();

  const out: ImportedChat[] = [];
  const warnings: string[] = [];

  if (chats.length === 0) {
    warnings.push("No OpenWebUI chats found in source.",);
    return { chats: out, warnings, };
  }

  for (const chat of chats) {
    const id = typeof chat.id === "string" ? chat.id : "";
    if (id.trim() === "") { continue; }

    let records: MsgRecord[] = [];
    let sourceLabel: "chat_message" | "legacy_blob" = "legacy_blob";
    let currentMessageId = typeof chat.current_message_id === "string" && chat.current_message_id.trim() !== ""
      ? chat.current_message_id
      : null;

    if (hasChatMessageTable) {
      const rows = readChatMessageRows(db, id,);
      if (rows.length > 0) {
        records = messageRowsToRecords(rows,);
        sourceLabel = "chat_message";
      }
    }

    if (records.length === 0) {
      const blob = blobToRecords(chat.chat,);
      records = blob.records;
      sourceLabel = "legacy_blob";
      if (currentMessageId === null && blob.currentId !== null) { currentMessageId = blob.currentId; }
    }

    if (records.length === 0) {
      warnings.push(`OpenWebUI chat '${id}' has no importable messages; skipped.`,);
      continue;
    }

    out.push(buildImportedChat(chat, records, currentMessageId, sourceLabel,),);
  }

  return { chats: out, warnings, };
}

/**
 * Extract chats from a read-only snapshot DB path.
 *
 * @throws {OpenWebUiImportError} When the snapshot is missing or contains invalid OpenWebUI chat data.
 */
export function extractOpenWebUiChatsFromSnapshot(
  snapshotPath: string,
  opts: ExtractOpenWebUiChatsOptions = {},
): OpenWebUiChatExtraction {
  const db = openReadOnlySqlite(snapshotPath,);
  try {
    return extractOpenWebUiChats(db, opts,);
  } finally {
    db.close();
  }
}

/**
 * Snapshot an OpenWebUI source and extract chats/messages.
 * Caller owns `cleanup()`.
 *
 * @throws {OpenWebUiImportError} When the source cannot be snapshotted or contains invalid OpenWebUI chat data.
 */
export function readOpenWebUiChats(
  sourceRootInput: string,
  opts: ReadOpenWebUiSourceOptions & ExtractOpenWebUiChatsOptions = {},
): ReadOpenWebUiChatsResult {
  const snapshot = snapshotOpenWebUiDb(sourceRootInput, { tmpDir: opts.tmpDir, },);
  try {
    const db = openReadOnlySqlite(snapshot.snapshotPath,);
    try {
      const schema = detectOpenWebUiSchema(db,);
      const counts = collectOpenWebUiCounts(db, schema.tablesPresent,);
      const extraction = extractOpenWebUiChats(db, { chatIds: opts.chatIds, },);

      const manifest: OpenWebUiSourceManifest = {
        sourceRoot: snapshot.sourceRoot,
        dbSnapshotPath: snapshot.snapshotPath,
        alembicVersion: schema.alembicVersion,
        tablesPresent: schema.tablesPresent,
        counts,
        warnings: [...snapshot.warnings, ...schema.warnings,],
        features: schema.features,
        skippedSecrets: countOpenWebUiSkippedSecrets(db,),
      };

      const redactionHome = opts.redactHomePath === undefined ? defaultRedactHomePath() : opts.redactHomePath;
      const redacted = redactManifestPaths(manifest, redactionHome,);
      redacted.warnings = redacted.warnings.map((w,) => redactHomePath(w, redactionHome,));

      return {
        ...extraction,
        manifest: redacted,
        sourceRoot: snapshot.sourceRoot,
        snapshotPath: snapshot.snapshotPath,
        cleanup: snapshot.cleanup,
      };
    } finally {
      db.close();
    }
  } catch (err) {
    snapshot.cleanup();
    throw err;
  }
}

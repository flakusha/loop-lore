// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat-import normalizer: turns a loop-lore JSON export or a SillyTavern
 * JSONL transcript into the canonical {@link ImportedChat} shape.
 *
 * Pure: no database, no request context. Malformed input is reported through
 * the {@link ImportParseResult} union instead of throwing.
 */
import {
  ChatMode,
  ChatType,
  ChatVisibility,
  MessageRole,
  MessageVisibility,
} from "../../db/enums";
import { isRecord, safeJsonParse, } from "../../utils";
import { finalizeMessages, type PendingMessage, toSqliteUtc, } from "./timestamps";
import type { ImportedAttachment, ImportedChat, ImportParseResult, } from "./types";

/** Hard cap on the uploaded file, enforced server-side before parsing. */
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
/** Hard cap on imported messages; a longer transcript is rejected whole. */
export const MAX_IMPORT_MESSAGES = 5000;

const ATTACHMENTS_WARNING = "Attachments are not imported (v1).";
/** Cap on restored attachments per message; the excess is counted as a dropped entry. */
const MAX_ATTACHMENTS_PER_MESSAGE = 20;
const VISIBILITY_WARNING = "Some messages have no visibility in the export; they are imported as visible.";
const STATUS_WARNING = "Message status is not in the export; messages are stored as confirmed.";
const OPENWEBUI_UNSUPPORTED_BLOCK_WARNING = "OpenWebUI reasoning/function_call blocks were ignored.";
const OPENWEBUI_MODEL_PROVENANCE_WARNING =
  "OpenWebUI model ids are preserved as message provenance, not as loop-lore model config.";
/**
 * Read `raw` as a member of a string-valued enum object.
 * @param values - the enum object (e.g. `ChatType`)
 * @param raw - untrusted JSON value
 * @returns the matching member, or undefined
 */
function enumMember<T extends string,>(values: Record<string, T>, raw: unknown,): T | undefined {
  if (typeof raw !== "string") { return undefined; }
  return (Object.values(values,) as string[]).includes(raw,) ? (raw as T) : undefined;
}

/**
 * @param value - untrusted JSON value
 * @returns the value when it is a string, else null
 */
function stringField(value: unknown,): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Read one untrusted attachment record.
 * @param entry - untrusted array element
 * @returns metadata, or null when the entry carries no usable asset id
 */
function attachmentMetadata(entry: unknown,): ImportedAttachment | null {
  if (!isRecord(entry,)) { return null; }
  const assetId = stringField(entry.assetId,);
  if (assetId === null || assetId.trim() === "") { return null; }
  const order = typeof entry.order === "number" && Number.isFinite(entry.order,) ? entry.order : null;
  const caption = stringField(entry.caption,);
  const label = stringField(entry.label,);
  return {
    assetId,
    ...(order === null ? {} : { order, }),
    ...(caption === null ? {} : { caption, }),
    ...(label === null ? {} : { label, }),
  };
}

/**
 * Parse an untrusted `attachments` field into importable metadata.
 *
 * Asset ids are references only: nothing is created here and ownership is
 * re-checked when restoring. Malformed records, a non-array payload and
 * overflow past the cap are counted as dropped entries.
 * @param value - untrusted `attachments` field
 * @returns accepted attachments plus the dropped count
 */
function parseAttachments(value: unknown,): { attachments: ImportedAttachment[]; dropped: number } {
  if (!Array.isArray(value,)) {
    const isEmpty = value === null || value === undefined || value === "" ||
      (typeof value === "string" && value.trim() === "[]");

    return { attachments: [], dropped: isEmpty ? 0 : 1, };
  }

  const attachments: ImportedAttachment[] = [];
  let dropped = 0;
  for (const entry of value) {
    const attachment = attachmentMetadata(entry,);
    if (attachment === null || attachments.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
      dropped += 1;
      continue;
    }

    attachments.push(attachment,);
  }

  return { attachments, dropped, };
}

/**
 * @param dropped - attachment entries that could not be imported
 * @returns a warning list (empty when nothing was dropped)
 */
function attachmentWarnings(dropped: number,): string[] {
  return dropped > 0 ? [`${dropped} attachment entries were malformed or over the per-message limit.`,] : [];
}

/**
 * Parse loop-lore's own `GET /api/chats/:id/export?format=json` shape.
 * @param doc - parsed JSON document
 * @returns the normalized chat, or null when the document is another format
 */
function parseLoopLoreExport(doc: Record<string, unknown>,): ImportedChat | null {
  const chat = doc.chat;
  const rawMessages = doc.messages;
  if (!isRecord(chat,) || !Array.isArray(rawMessages,)) { return null; }

  const pending: PendingMessage[] = [];
  let skipped = 0;
  let missingVisibility = false;
  let droppedAttachments = 0;
  for (const entry of rawMessages) {
    if (pending.length > MAX_IMPORT_MESSAGES) { break; }
    if (!isRecord(entry,)) {
      skipped += 1;
      continue;
    }

    const content = stringField(entry.content,);
    if (content === null) {
      skipped += 1;
      continue;
    }

    const role = enumMember(MessageRole, entry.role,) ?? MessageRole.Assistant;
    const isUser = role === MessageRole.User;
    const visibility = enumMember(MessageVisibility, entry.visibility,);
    if (visibility === undefined) { missingVisibility = true; }
    const attachmentParse = parseAttachments(entry.attachments,);
    droppedAttachments += attachmentParse.dropped;
    pending.push({
      role,
      speaker: stringField(entry.author,) ?? (isUser ? "User" : "Character"),
      isUser,
      content,
      timestamp: entry.created_at,
      visibility: visibility ?? MessageVisibility.Visible,
      sourceId: stringField(entry.id,) ?? undefined,
      parentId: stringField(entry.parent_id,),
      modelId: stringField(entry.model_id,),
      tokenCount: (typeof entry.token_count === "number" && Number.isFinite(entry.token_count,)
        ? entry.token_count
        : null) ??
        (typeof entry.token_count_total === "number" && Number.isFinite(entry.token_count_total,)
          ? entry.token_count_total
          : null),
      attachments: attachmentParse.attachments.length > 0 ? attachmentParse.attachments : undefined,
    },);
  }

  return {
    format: "loop-lore",
    name: stringField(chat.name,) ?? "Imported chat",
    type: enumMember(ChatType, chat.type,) ?? ChatType.Direct,
    mode: enumMember(ChatMode, chat.mode,) ?? ChatMode.Direct,
    visibility: enumMember(ChatVisibility, chat.visibility,),
    authorNote: stringField(chat.author_note,),
    createdAt: toSqliteUtc(chat.created_at,),
    messages: finalizeMessages(pending,),
    skipped,
    warnings: [
      ...(missingVisibility ? [VISIBILITY_WARNING,] : []),
      STATUS_WARNING,
      ...attachmentWarnings(droppedAttachments,),
    ],
  };
}

/**
 * Parse SillyTavern's JSONL transcript: one JSON object per line, message
 * lines carrying `mes` (plus `is_user`, `name`, `send_date`).
 * @param lines - file split into lines
 * @param filename - original filename, used for the chat name
 * @returns the normalized chat, or null when no line carries a message
 */
function parseSillyTavernJsonl(lines: string[], filename?: string,): ImportedChat | null {
  let userName = "User";
  let characterName = "Character";
  const pending: PendingMessage[] = [];
  let skipped = 0;

  for (const line of lines) {
    if (pending.length > MAX_IMPORT_MESSAGES) { break; }
    if (line.trim() === "") { continue; }
    const parsed = safeJsonParse<unknown>(line,);
    if (!parsed.ok || !isRecord(parsed.value,)) {
      skipped += 1;
      continue;
    }

    const entry = parsed.value;
    if (typeof entry.user_name === "string" && entry.user_name.trim() !== "") {
      userName = entry.user_name;
    }

    if (typeof entry.character_name === "string" && entry.character_name.trim() !== "") {
      characterName = entry.character_name;
    }

    const content = stringField(entry.mes,);
    if (content === null) {
      // Header/metadata lines are expected; anything else is a skipped entry.
      const isMetadata = "user_name" in entry || "character_name" in entry || "chat_metadata" in entry ||
        "create_date" in entry;

      if (!isMetadata) { skipped += 1; }
      continue;
    }

    const name = stringField(entry.name,);
    const isSystem = entry.is_system === true;
    const isUser = !isSystem && (typeof entry.is_user === "boolean" ? entry.is_user : name === userName);
    pending.push({
      role: isSystem ? MessageRole.System : isUser ? MessageRole.User : MessageRole.Character,
      speaker: name ?? (isSystem ? "System" : isUser ? userName : characterName),
      isUser,
      content,
      timestamp: entry.send_date,
      visibility: MessageVisibility.Visible,
    },);
  }

  if (pending.length === 0) { return null; }

  return {
    format: "sillytavern",
    name: filename ? filename.replace(/\.[^.]*$/, "",) : `${characterName} chat`,
    type: ChatType.Direct,
    mode: ChatMode.Direct,
    authorNote: null,
    messages: finalizeMessages(pending,),
    skipped,
    warnings: [ATTACHMENTS_WARNING,],
  };
}

/** @returns true when value is a plain object record (not an array). */
function isMessageMap(value: unknown,): value is Record<string, unknown> {
  return isRecord(value,) && !Array.isArray(value,);
}

/** @returns OpenWebUI history object when the doc carries an explicit history graph. */
function openWebUiHistory(doc: Record<string, unknown>,): Record<string, unknown> | null {
  const hist = doc.history;
  if (isMessageMap(hist,) && (isMessageMap(hist.messages,) || typeof hist.currentId === "string")) { return hist; }
  const chat = doc.chat;
  if (isMessageMap(chat,)) {
    const nested = chat.history;
    if (isMessageMap(nested,) && (isMessageMap(nested.messages,) || typeof nested.currentId === "string")) {
      return nested;
    }
  }

  return null;
}

/** @returns true when the JSON doc should be parsed as an OpenWebUI chat export. */
function looksLikeOpenWebUiChat(doc: Record<string, unknown>,): boolean {
  if (openWebUiHistory(doc,) !== null) { return true; }
  if (!Array.isArray(doc.messages,)) { return false; }
  let sawOpenWebUiKey = false;
  for (const entry of doc.messages) {
    if (
      isRecord(entry,) && ("parentId" in entry || "modelId" in entry || "childrenIds" in entry || "modelName" in entry)
    ) {
      sawOpenWebUiKey = true;
      break;
    }
  }

  if (!sawOpenWebUiKey) { return false; }
  // Loop-lore exports use snake_case message keys; camelCase OpenWebUI keys win.
  if (isMessageMap(doc.chat,) && Array.isArray(doc.messages,)) {
    return doc.messages.some((entry,) =>
      isRecord(entry,) && ("parentId" in entry || "modelId" in entry || "childrenIds" in entry || "modelName" in entry)
    );
  }

  return true;
}

/** @returns message content text and whether unsupported blocks were seen. */
function readOpenWebUiContent(value: unknown,): { content: string | null; sawUnsupportedBlock: boolean } {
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
function openWebUiRole(roleRaw: unknown,): { role: MessageRole; isUser: boolean } | null {
  if (typeof roleRaw !== "string" || roleRaw.trim() === "") { return null; }
  const role = roleRaw.trim().toLowerCase();
  if (role === "user") { return { role: MessageRole.User, isUser: true, }; }
  if (role === "assistant") { return { role: MessageRole.Assistant, isUser: false, }; }
  if (role === "system") { return { role: MessageRole.System, isUser: false, }; }
  return null;
}

/** @returns the first string value from a candidate list. */
function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") { return value; }
  }

  return null;
}

interface OpenWebUiMessageRecord {
  id: string;
  entry: Record<string, unknown>;
}

/** @returns deterministic message records from a history map or messages array. */
function openWebUiMessageRecords(
  history: Record<string, unknown> | null,
  doc: Record<string, unknown>,
): OpenWebUiMessageRecord[] {
  const fromHistory = history !== null && isMessageMap(history.messages,) ? history.messages : null;
  if (fromHistory !== null) {
    const out: OpenWebUiMessageRecord[] = [];
    for (const [key, value,] of Object.entries(fromHistory,)) {
      if (!isRecord(value,)) { continue; }
      const id = stringField(value.id,) ?? key;
      if (id.trim() === "") { continue; }
      out.push({ id, entry: value, },);
    }

    return out;
  }

  const raw = doc.messages;
  if (!Array.isArray(raw,)) { return []; }
  const out: OpenWebUiMessageRecord[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const value = raw[i];
    if (!isRecord(value,)) { continue; }
    const id = stringField(value.id,) ?? `__index_${i}`;
    out.push({ id, entry: value, },);
  }

  return out;
}

/** @returns active leaf path ids (root -> leaf). */
function openWebUiActivePath(
  records: OpenWebUiMessageRecord[],
  currentId: unknown,
): { ids: string[]; warning: string | null } {
  const byId = new Map<string, Record<string, unknown>>();
  for (const record of records) { byId.set(record.id, record.entry,); }

  const leaf = typeof currentId === "string" && currentId.trim() !== "" && byId.has(currentId,) ? currentId : null;
  if (leaf !== null) {
    const path: string[] = [];
    const seen = new Set<string>();
    let cur: string | null = leaf;
    while (cur !== null && !seen.has(cur,)) {
      seen.add(cur,);
      path.push(cur,);
      const entry = byId.get(cur,);
      const parent = entry ? firstString(entry.parentId, entry.parent_id,) : null;
      cur = parent !== null && byId.has(parent,) ? parent : null;
    }

    path.reverse();
    return { ids: path, warning: null, };
  }

  const ts = (entry: Record<string, unknown>,): number => {
    const n = entry.timestamp ?? entry.created_at ?? entry.createdAt ?? entry.ts;
    return typeof n === "number" && Number.isFinite(n,) ? n : Number.POSITIVE_INFINITY;
  };

  const byCreatedThenId = (a: OpenWebUiMessageRecord, b: OpenWebUiMessageRecord,): number => {
    const d = ts(a.entry,) - ts(b.entry,);
    if (d !== 0) { return d; }
    return a.id.localeCompare(b.id,);
  };

  const hasParentLinks = records.some((r,) => {
    const p = firstString(r.entry.parentId, r.entry.parent_id,);
    return p !== null && byId.has(p,) && p !== r.id;
  },);

  if (!hasParentLinks) {
    const sorted = [...records,].sort(byCreatedThenId,);
    return {
      ids: sorted.map((r,) => r.id),
      warning: "OpenWebUI currentId was missing; imported messages in chronological order.",
    };
  }

  const children = new Map<string, OpenWebUiMessageRecord[]>();
  const roots: OpenWebUiMessageRecord[] = [];
  for (const record of records) {
    const parent = firstString(record.entry.parentId, record.entry.parent_id,);
    if (parent !== null && byId.has(parent,) && parent !== record.id) {
      const list = children.get(parent,) ?? [];
      list.push(record,);
      children.set(parent, list,);
    } else {
      roots.push(record,);
    }
  }

  const byLatestThenId = (a: OpenWebUiMessageRecord, b: OpenWebUiMessageRecord,): number => {
    const d = ts(b.entry,) - ts(a.entry,);
    if (d !== 0) { return d; }
    return a.id.localeCompare(b.id,);
  };

  const sortedRoots = [...roots,].sort(byCreatedThenId,);
  let cur = sortedRoots[0] ?? null;
  const ids: string[] = [];
  const seen = new Set<string>();
  while (cur !== null && !seen.has(cur.id,)) {
    seen.add(cur.id,);
    ids.push(cur.id,);
    const kids = (children.get(cur.id,) ?? []).filter((k,) => !seen.has(k.id,));
    kids.sort(byLatestThenId,);
    cur = kids[0] ?? null;
  }

  return {
    ids,
    warning: "OpenWebUI currentId was missing; imported a deterministic root-to-latest leaf path.",
  };
}

/**
 * Parse an OpenWebUI chat JSON export into the canonical import shape.
 * @param doc - parsed JSON document
 * @param filename - original filename, used as a fallback chat name
 * @returns the normalized chat, or null when the document is another format
 */
function parseOpenWebUIChat(doc: Record<string, unknown>, filename?: string,): ImportedChat | null {
  if (!looksLikeOpenWebUiChat(doc,)) { return null; }

  const history = openWebUiHistory(doc,);
  const records = openWebUiMessageRecords(history, doc,);
  if (records.length === 0) {
    // Detected as OpenWebUI but no importable message records.
    return {
      format: "openwebui",
      name:
        firstString(doc.title, isMessageMap(doc.chat,) ? doc.chat.title : null, filename?.replace(/\.[^.]*$/, "",),) ??
          "Imported chat",
      type: ChatType.Direct,
      mode: ChatMode.Direct,
      authorNote: null,
      messages: [],
      skipped: 0,
      warnings: [],
    };
  }

  const currentId = history?.currentId ?? doc.currentId ?? (isMessageMap(doc.chat,) ? doc.chat.currentId : undefined);
  const { ids, warning: pathWarning, } = openWebUiActivePath(records, currentId,);
  const byId = new Map<string, Record<string, unknown>>();
  for (const record of records) { byId.set(record.id, record.entry,); }

  const orderedEntries: Record<string, unknown>[] = [];
  for (const id of ids) {
    const entry = byId.get(id,);
    if (entry) { orderedEntries.push(entry,); }
  }

  const pending: PendingMessage[] = [];
  let skipped = 0;
  let emptyRoleSkipped = 0;
  let sawUnsupportedBlock = false;
  const modelIds = new Set<string>();

  for (const entry of orderedEntries) {
    if (pending.length > MAX_IMPORT_MESSAGES) { break; }

    const roleInfo = openWebUiRole(entry.role,);
    if (roleInfo === null) {
      skipped += 1;
      if (typeof entry.role !== "string" || entry.role.trim() === "") { emptyRoleSkipped += 1; }
      continue;
    }

    const contentResult = readOpenWebUiContent(entry.content,);
    const outputHasUnsupported = Array.isArray(entry.output,) && entry.output.some((b,) => {
      if (!isRecord(b,)) { return false; }
      const t = stringField(b.type,);
      return t === "reasoning" || t === "function_call" || t === "function_call_output";
    },);

    if (contentResult.sawUnsupportedBlock || outputHasUnsupported) { sawUnsupportedBlock = true; }
    if (contentResult.content === null) {
      skipped += 1;
      continue;
    }

    const directModelId = firstString(entry.modelId, entry.model_id, entry.model,);
    const modelFromList = directModelId === null && Array.isArray(entry.models,)
      ? entry.models.find((m,): m is string => typeof m === "string" && m.trim() !== "") ?? null
      : null;

    const resolvedModelId = directModelId ?? modelFromList;
    if (resolvedModelId !== null) { modelIds.add(resolvedModelId,); }

    pending.push({
      role: roleInfo.role,
      speaker: stringField(entry.name,) ??
        (roleInfo.isUser ? "User" : (firstString(entry.modelName, resolvedModelId,) ?? "Assistant")),
      isUser: roleInfo.isUser,
      content: contentResult.content,
      timestamp: entry.timestamp ?? entry.created_at ?? entry.createdAt ?? entry.ts,
      visibility: MessageVisibility.Visible,
      sourceId: stringField(entry.id,) ?? undefined,
      parentId: firstString(entry.parentId, entry.parent_id,),
      modelId: resolvedModelId,
      tokenCount: null,
    },);
  }

  const name = firstString(
    doc.title,
    isMessageMap(doc.chat,) ? doc.chat.title : null,
    filename?.replace(/\.[^.]*$/, "",),
  ) ?? "Imported chat";

  const warnings: string[] = [];
  if (pathWarning) { warnings.push(pathWarning,); }
  if (emptyRoleSkipped > 0) { warnings.push(`${emptyRoleSkipped} message(s) with an empty role were skipped.`,); }
  if (sawUnsupportedBlock) { warnings.push(OPENWEBUI_UNSUPPORTED_BLOCK_WARNING,); }
  if (modelIds.size > 0) {
    const sample = [...modelIds,].slice(0, 5,).join(", ",);
    const suffix = modelIds.size > 5 ? ` (+${modelIds.size - 5} more)` : "";
    warnings.push(`${OPENWEBUI_MODEL_PROVENANCE_WARNING} (${sample}${suffix})`,);
  }

  warnings.push(STATUS_WARNING,);

  return {
    format: "openwebui",
    name,
    type: ChatType.Direct,
    mode: ChatMode.Direct,
    authorNote: null,
    messages: finalizeMessages(pending,),
    skipped,
    warnings,
  };
}
/**
 * Detect the format of a chat file and normalize it.
 * @param text - raw file contents
 * @param filename - optional original filename (names the imported chat)
 * @returns the normalized chat or a readable error
 */
export function normalizeChatImport(text: string, filename?: string,): ImportParseResult {
  if (text.trim() === "") { return { ok: false, error: "The file is empty.", }; }

  const bytes = Buffer.byteLength(text, "utf8",);
  if (bytes > MAX_IMPORT_BYTES) {
    return { ok: false, error: `The file is too large (${bytes} bytes; limit ${MAX_IMPORT_BYTES}).`, };
  }

  const whole = safeJsonParse<unknown>(text,);
  const doc = whole.ok && isRecord(whole.value,) ? whole.value : null;
  const imported = (doc ? (parseOpenWebUIChat(doc, filename,) ?? parseLoopLoreExport(doc,)) : null) ??
    parseSillyTavernJsonl(text.split(/\r?\n/,), filename,);

  if (!imported) {
    return {
      ok: false,
      error: "Unrecognized chat file. Expected a loop-lore JSON export or SillyTavern JSONL.",
    };
  }

  if (imported.messages.length === 0) {
    return { ok: false, error: "The file contains no importable messages.", };
  }

  if (imported.messages.length > MAX_IMPORT_MESSAGES) {
    return {
      ok: false,
      error: `The chat has more than ${MAX_IMPORT_MESSAGES} messages (limit ${MAX_IMPORT_MESSAGES}).`,
    };
  }

  return { ok: true, value: imported, };
}

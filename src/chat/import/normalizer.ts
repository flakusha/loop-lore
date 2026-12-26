// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 1164
// Cohesive pure normalizer: loop-lore JSON and SillyTavern JSONL parsing share the canonical ImportedChat construction; no I/O seam to split on.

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
const OPENWEBUI_CYCLE_TRUNCATED_WARNING =
  "OpenWebUI parent cycle detected; the walk was truncated at an already-visited message and a deterministic root-to-latest leaf path was imported.";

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
      isRecord(entry,) && ("parentId" in entry || "childrenIds" in entry || "modelName" in entry)
    ) {
      sawOpenWebUiKey = true;
      break;
    }
  }

  if (!sawOpenWebUiKey) { return false; }
  // Loop-lore exports use snake_case message keys; camelCase OpenWebUI keys win.
  if (isMessageMap(doc.chat,) && Array.isArray(doc.messages,)) {
    return doc.messages.some((entry,) =>
      isRecord(entry,) && ("parentId" in entry || "childrenIds" in entry || "modelName" in entry)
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

/** @returns active leaf path ids (root -> leaf) via the shared OpenWebUI path rule. */
function openWebUiActivePath(
  records: OpenWebUiMessageRecord[],
  currentId: unknown,
): { ids: string[]; warning: string | null } {
  const adapted: OpenWebUiPathRecord[] = records.map((r,) => ({
    id: r.id,
    parentId: firstString(r.entry.parentId, r.entry.parent_id,),
    timestamp: r.entry.timestamp ?? r.entry.created_at ?? r.entry.createdAt ?? r.entry.ts,
  }));

  return selectOpenWebUiActivePath(
    adapted,
    typeof currentId === "string" && currentId.trim() !== "" ? currentId : null,
  );
}

/**
 * Minimal message fields the shared OpenWebUI active-path selection needs.
 */
export interface OpenWebUiPathRecord {
  /** Stable source message id. */
  id: string;
  /** Resolved parent id; may reference a missing id (dangling) or the record itself (self). */
  parentId: string | null;
  /** Raw timestamp value; non-finite values sort last. */
  timestamp: unknown;
}

function openWebUiTimestampValue(timestamp: unknown,): number {
  return typeof timestamp === "number" && Number.isFinite(timestamp,) ? timestamp : Number.POSITIVE_INFINITY;
}

function comparePathRecordsByCreatedThenId(a: OpenWebUiPathRecord, b: OpenWebUiPathRecord,): number {
  const ta = openWebUiTimestampValue(a.timestamp,);
  const tb = openWebUiTimestampValue(b.timestamp,);
  if (ta !== tb) { return ta - tb; }
  return a.id.localeCompare(b.id,);
}

function comparePathRecordsByLatestThenId(a: OpenWebUiPathRecord, b: OpenWebUiPathRecord,): number {
  const ta = openWebUiTimestampValue(a.timestamp,);
  const tb = openWebUiTimestampValue(b.timestamp,);
  if (ta !== tb) { return tb - ta; }
  return a.id.localeCompare(b.id,);
}

/**
 * Shared OpenWebUI active-path rule, used by both the JSON normalizer and the
 * DB snapshot extractor so both entry points import the same rows:
 * follow the export's currentId ancestry when present; otherwise, when parent
 * links exist, walk from the earliest-created root and always follow the
 * latest-timestamp child (ties by id) — a deterministic root-to-latest path;
 * without parent links, import in chronological order. A pure parent cycle
 * with no current id has no roots, so the cycle breaks at the earliest-created
 * record and its rows are imported instead of being dropped silently. Cycles
 * anchored under a real root truncate the walk at the first revisit; the
 * returned warning names the cycle so the operator is never told a clean
 * root-to-latest import happened when the walk ended inside a loop.
 * @param records - all message records of one chat (duplicate ids: last map write wins)
 * @param currentId - the export's current message id, or null when missing/unknown
 * @returns ordered ids (root -> leaf) and a warning when the currentId was not usable
 */
export function selectOpenWebUiActivePath(
  records: readonly OpenWebUiPathRecord[],
  currentId: string | null,
): { ids: string[]; warning: string | null } {
  const byId = new Map<string, OpenWebUiPathRecord>();
  for (const record of records) { byId.set(record.id, record,); }

  let ancestryCycle = false;
  const walkAncestry = (leafId: string,): string[] => {
    const path: string[] = [];
    const seen = new Set<string>();
    let cur: string | null = leafId;
    while (cur !== null && !seen.has(cur,)) {
      seen.add(cur,);
      path.push(cur,);
      const entry = byId.get(cur,);
      const parent = entry?.parentId ?? null;
      const next = parent !== null && byId.has(parent,) ? parent : null;
      if (next !== null && seen.has(next,)) { ancestryCycle = true; }
      cur = next;
    }

    path.reverse();
    return path;
  };

  const children = new Map<string, OpenWebUiPathRecord[]>();
  const roots: OpenWebUiPathRecord[] = [];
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

  const usableCurrent = currentId !== null && currentId.trim() !== "" && byId.has(currentId,) ? currentId : null;
  if (usableCurrent !== null) {
    const ancestryPath = walkAncestry(usableCurrent,);
    // A cyclic ancestry truncates the current chain silently. When a real root
    // exists outside the cycle, fall through to the deterministic root walk so
    // the path is anchored; a pure cycle keeps the ancestry order (every row
    // still imports) and only the warning names the cycle.
    if (!ancestryCycle) { return { ids: ancestryPath, warning: null, }; }
    if (roots.length === 0) {
      return { ids: ancestryPath, warning: OPENWEBUI_CYCLE_TRUNCATED_WARNING, };
    }
  }

  // Any record whose parent is not a valid foreign id landed in `roots` above,
  // so parent links exist exactly when some record was filed as a child.
  if (roots.length === records.length) {
    const sorted = [...records,].sort(comparePathRecordsByCreatedThenId,);
    return {
      ids: sorted.map((r,) => r.id),
      warning: "OpenWebUI current id was missing; imported messages in chronological order.",
    };
  }

  // A pure cycle leaves `roots` empty; break it at the earliest-created record
  // so every row is still imported (the shared parent-graph repair then flags it).
  let cycleBroken = false;
  let rootPool = roots;
  if (rootPool.length === 0) {
    const anchor = [...records,].sort(comparePathRecordsByCreatedThenId,)[0] ?? null;
    if (anchor === null) {
      return { ids: [], warning: "OpenWebUI current id was missing; no importable messages were found.", };
    }

    cycleBroken = true;
    rootPool = [anchor,];
  }

  const sortedRoots = [...rootPool,].sort(comparePathRecordsByCreatedThenId,);
  let cur = sortedRoots[0] ?? null;
  const ids: string[] = [];
  const seen = new Set<string>();
  let anchoredCycle = false;
  while (cur !== null && !seen.has(cur.id,)) {
    seen.add(cur.id,);
    ids.push(cur.id,);
    const rawKids = children.get(cur.id,) ?? [];
    const kids = rawKids.filter((k,) => !seen.has(k.id,));
    if (kids.length !== rawKids.length) { anchoredCycle = true; }
    kids.sort(comparePathRecordsByLatestThenId,);
    cur = kids[0] ?? null;
  }

  return {
    ids,
    warning: cycleBroken
      ? "OpenWebUI parent cycle with no current id; the cycle was broken at the earliest message and a deterministic root-to-latest leaf path was imported."
      : ancestryCycle || anchoredCycle
      ? OPENWEBUI_CYCLE_TRUNCATED_WARNING
      : "OpenWebUI current id was missing; imported a deterministic root-to-latest leaf path.",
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

  const parentRepairs = repairOpenWebUiParentGraph(pending,);
  const duplicateIds = records.length - new Set(records.map((r,) => r.id),).size;

  const name = firstString(
    doc.title,
    isMessageMap(doc.chat,) ? doc.chat.title : null,
    filename?.replace(/\.[^.]*$/, "",),
  ) ?? "Imported chat";

  const warnings: string[] = [];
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

/** @returns trimmed non-empty string, else null. */
function trimmed(value: unknown,): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** @returns a normalized role from common role labels. */
function commonRole(raw: unknown,): { role: MessageRole; isUser: boolean } | null {
  if (typeof raw !== "string") { return null; }
  const role = raw.trim().toLowerCase();
  if (role === "user" || role === "human") { return { role: MessageRole.User, isUser: true, }; }
  if (
    role === "assistant" || role === "bot" || role === "char" || role === "character" || role === "model"
  ) { return { role: MessageRole.Character, isUser: false, }; }

  if (role === "system") { return { role: MessageRole.System, isUser: false, }; }
  return null;
}

/** @returns text content from a string, OpenAI-like blocks, or {text/value/msg} object. */
function readGenericContent(value: unknown,): { content: string | null; lossy: boolean } {
  if (typeof value === "string") { return { content: value, lossy: false, }; }
  if (Array.isArray(value,)) {
    let lossy = false;
    const parts: string[] = [];
    for (const block of value) {
      if (typeof block === "string") {
        parts.push(block,);
        continue;
      }

      if (!isRecord(block,)) {
        lossy = true;
        continue;
      }

      const type = stringField(block.type,);
      if (type === "tool_calls" || type === "tool_call" || type === "function_call" || type === "thought") {
        lossy = true;
        continue;
      }

      const text = stringField(block.text,) ?? (isRecord(block.text,) ? stringField(block.text.value,) : null) ??
        stringField(block.content,) ?? stringField(block.value,);

      if (text !== null) {
        parts.push(text,);
        continue;
      }

      lossy = true;
    }

    if (parts.length > 0) { return { content: parts.join("",), lossy, }; }
    return { content: null, lossy, };
  }

  if (isRecord(value,)) {
    const text = stringField(value.text,) ?? (isRecord(value.text,) ? stringField(value.text.value,) : null) ??
      stringField(value.value,) ?? stringField(value.content,);

    if (text !== null) { return { content: text, lossy: false, }; }
  }

  return { content: null, lossy: false, };
}

/** @returns true when value looks like an OpenAI/Jan thread content block. */
function hasThreadContentBlocks(value: unknown,): boolean {
  return Array.isArray(value,) &&
    value.some((b,) =>
      isRecord(b,) && (stringField(b.type,) === "text" || stringField(b.type,) === "input_text") &&
      (isRecord(b.text,) || typeof b.text === "string")
    );
}

/** @returns true when doc looks like a KoboldAI Lite / KoboldCPP save. */
function looksLikeKobold(doc: Record<string, unknown>,): boolean {
  if (!Array.isArray(doc.actions,) || doc.actions.length === 0) { return false; }
  if (!doc.actions.every((a,) => typeof a === "string")) { return false; }
  return "memory" in doc || "authorsnote" in doc || "authornote" in doc || "worldinfo" in doc ||
    "savedsettings" in doc || "actions_metadata" in doc || "wifolders_d" in doc || "saved_story" in doc ||
    "anotes" in doc || "anotetemplate" in doc || "prompt_wi_highlighted_text" in doc;
}

/** Parse a KoboldAI Lite / KoboldCPP saved chat/story. */
function parseKobold(doc: Record<string, unknown>, filename?: string,): ImportedChat | null {
  if (!looksLikeKobold(doc,)) { return null; }
  const actions = doc.actions as string[];
  const metadata = isRecord(doc.actions_metadata,) ? doc.actions_metadata : null;
  const pending: PendingMessage[] = [];
  let skipped = 0;
  let guessedRoles = false;

  for (let i = 0; i < actions.length; i += 1) {
    if (pending.length > MAX_IMPORT_MESSAGES) { break; }
    const content = actions[i] ?? "";
    if (content.trim() === "") {
      skipped += 1;
      continue;
    }

    const meta = metadata && isRecord(metadata[String(i,)],) ? (metadata[String(i,)] as Record<string, unknown>) : null;
    const metaRole = meta ? commonRole(meta.role,) : null;
    const metaIsUser = meta && typeof meta.is_user === "boolean" ? meta.is_user : null;
    const isUser = metaIsUser ?? metaRole?.isUser ?? false;
    const role = metaRole?.role ?? (isUser ? MessageRole.User : MessageRole.Character);
    if (metaRole === null && metaIsUser === null) { guessedRoles = true; }
    pending.push({
      role,
      speaker: trimmed(meta?.name,) ?? (isUser ? "User" : "Character"),
      isUser,
      content,
      timestamp: meta?.time ?? meta?.timestamp ?? null,
      visibility: MessageVisibility.Visible,
    },);
  }

  const warnings: string[] = [ATTACHMENTS_WARNING,];
  if (guessedRoles) {
    warnings.push(
      "Kobold action roles were not fully specified; turns were imported as assistant/narrative by default.",
    );
  }

  if ("memory" in doc || "authorsnote" in doc || "worldinfo" in doc || "saved_story" in doc) {
    warnings.push("Kobold memory/authorsnote/worldinfo/story settings were not imported as messages.",);
  }

  return {
    format: "kobold",
    name: firstString(doc.chat_name, doc.story_name, filename?.replace(/\\.[^.]*$/, "",),) ?? "Imported chat",
    type: ChatType.Direct,
    mode: ChatMode.Direct,
    authorNote: firstString(doc.authorsnote, doc.authornote,) ?? null,
    messages: finalizeMessages(pending,),
    skipped,
    warnings,
  };
}

/** @returns true when doc looks like a Jan conversation export. */
function looksLikeJan(doc: Record<string, unknown>,): boolean {
  if (!Array.isArray(doc.messages,) || doc.messages.length === 0) { return false; }
  if (looksLikeOpenWebUiChat(doc,)) { return false; }
  if (isRecord(doc.chat,) && doc.messages.some((m,) => isRecord(m,) && "author" in m && "visibility" in m)) {
    return false;
  }

  if (doc.object === "thread" || doc.object === "assistant") { return true; }
  return doc.messages.some((m,) => {
    if (!isRecord(m,)) { return false; }
    if (typeof m.thread_id === "string" || typeof m.threadId === "string") { return true; }
    const obj = stringField(m.object,);
    if (obj !== null && obj.startsWith("thread.",)) { return true; }
    return hasThreadContentBlocks(m.content,);
  },);
}

/** Parse a Jan conversation export. */
function parseJan(doc: Record<string, unknown>, filename?: string,): ImportedChat | null {
  if (!looksLikeJan(doc,)) { return null; }
  const raw = doc.messages as unknown[];
  const pending: PendingMessage[] = [];
  let skipped = 0;
  let lossy = false;

  for (const entry of raw) {
    if (pending.length > MAX_IMPORT_MESSAGES) { break; }
    if (!isRecord(entry,)) {
      skipped += 1;
      continue;
    }

    const roleInfo = commonRole(entry.role,);
    if (roleInfo === null) {
      skipped += 1;
      continue;
    }

    const contentResult = readGenericContent(entry.content,);
    if (contentResult.lossy) { lossy = true; }
    if (contentResult.content === null) {
      skipped += 1;
      continue;
    }

    pending.push({
      role: roleInfo.role,
      speaker: trimmed(entry.name,) ?? (roleInfo.isUser ? "User" : "Assistant"),
      isUser: roleInfo.isUser,
      content: contentResult.content,
      timestamp: entry.created_at ?? entry.createdAt ?? entry.completed_at ?? entry.timestamp,
      visibility: MessageVisibility.Visible,
      sourceId: stringField(entry.id,) ?? undefined,
      modelId: firstString(entry.model_id, entry.model, isRecord(entry.model,) ? entry.model.id : null,),
    },);
  }

  const warnings: string[] = [ATTACHMENTS_WARNING, STATUS_WARNING,];
  if (lossy) { warnings.push("Some Jan message blocks (tool calls/attachments/metadata) were not imported.",); }

  return {
    format: "jan",
    name: firstString(doc.name, doc.title, filename?.replace(/\\.[^.]*$/, "",),) ?? "Imported chat",
    type: ChatType.Direct,
    mode: ChatMode.Direct,
    authorNote: null,
    messages: finalizeMessages(pending,),
    skipped,
    warnings,
  };
}

/** @returns true when doc looks like a RisuAI chat export. */
function looksLikeRisuAi(doc: Record<string, unknown>,): boolean {
  const type = stringField(doc.type,);
  if (type !== null && type.toLowerCase().includes("risu",)) { return true; }
  if (!Array.isArray(doc.message,)) { return false; }
  return doc.message.some((m,) =>
    isRecord(m,) && "data" in m && typeof m.role === "string" &&
    ["char", "user", "bot", "assistant", "system",].includes(
      m.role.toLowerCase(),
    )
  );
}

/** Parse a RisuAI chat export. */
function parseRisuAi(doc: Record<string, unknown>, filename?: string,): ImportedChat | null {
  if (!looksLikeRisuAi(doc,)) { return null; }
  const raw = Array.isArray(doc.message,) ? doc.message : (Array.isArray(doc.messages,) ? doc.messages : []);
  const pending: PendingMessage[] = [];
  let skipped = 0;
  let lossy = false;

  for (const entry of raw) {
    if (pending.length > MAX_IMPORT_MESSAGES) { break; }
    if (!isRecord(entry,)) {
      skipped += 1;
      continue;
    }

    const roleInfo = commonRole(entry.role,);
    if (roleInfo === null) {
      skipped += 1;
      continue;
    }

    const content = stringField(entry.data,) ?? stringField(entry.content,) ?? stringField(entry.text,);
    if (content === null) {
      skipped += 1;
      continue;
    }

    if (entry.generationInfo || entry.promptInfo || entry.loreCache) { lossy = true; }
    pending.push({
      role: roleInfo.role,
      speaker: trimmed(entry.name,) ?? (roleInfo.isUser ? "User" : "Character"),
      isUser: roleInfo.isUser,
      content,
      timestamp: entry.time ?? entry.timestamp ?? entry.created_at,
      visibility: MessageVisibility.Visible,
      sourceId: stringField(entry.chatId,) ?? stringField(entry.id,) ?? undefined,
    },);
  }

  const warnings: string[] = [ATTACHMENTS_WARNING,];
  if (lossy) { warnings.push("RisuAI generation/lore/prompt metadata was not imported.",); }
  if ("localLore" in doc || "supaMemory" in doc || "supaMemoryData" in doc) {
    warnings.push("RisuAI lore/memory settings were not imported as messages.",);
  }

  return {
    format: "risuai",
    name: firstString(doc.name, filename?.replace(/\\.[^.]*$/, "",),) ?? "Imported chat",
    type: ChatType.Direct,
    mode: ChatMode.Direct,
    authorNote: firstString(doc.note,) ?? null,
    messages: finalizeMessages(pending,),
    skipped,
    warnings,
  };
}

/** @returns messages array from a CAI-like doc. */
function characterAiMessages(value: unknown,): unknown[] | null {
  if (Array.isArray(value,)) {
    return value.some((m,) => isRecord(m,) && typeof m.is_human === "boolean") ? value : null;
  }

  if (!isRecord(value,)) { return null; }
  for (const key of ["messages", "history", "chat_messages",]) {
    const raw = value[key];
    if (Array.isArray(raw,) && raw.some((m,) => isRecord(m,) && typeof m.is_human === "boolean")) { return raw; }
  }

  if (isRecord(value.chat,) && Array.isArray(value.chat.messages,)) {
    const raw = value.chat.messages;
    if (raw.some((m,) => isRecord(m,) && typeof m.is_human === "boolean")) { return raw; }
  }

  return null;
}

/** Parse a Character.AI chat export (JSON object or top-level array). */
function parseCharacterAi(value: unknown, filename?: string,): ImportedChat | null {
  const raw = characterAiMessages(value,);
  if (raw === null) { return null; }
  const doc = isRecord(value,) ? value : {};
  const pending: PendingMessage[] = [];
  let skipped = 0;
  let lossy = false;

  for (const entry of raw) {
    if (pending.length > MAX_IMPORT_MESSAGES) { break; }
    if (!isRecord(entry,)) {
      skipped += 1;
      continue;
    }

    if (typeof entry.is_human !== "boolean") {
      skipped += 1;
      continue;
    }

    const content = stringField(entry.text,) ?? stringField(entry.mes,) ?? stringField(entry.content,) ??
      (isRecord(entry.src,) ? stringField(entry.src.text,) : null);

    if (content === null) {
      skipped += 1;
      continue;
    }

    if (entry.src || entry.image_rel_path || entry.attachments) { lossy = true; }
    const src = isRecord(entry.src,) ? entry.src : null;
    const srcChar = src && isRecord(src["character"],) ? src["character"] : null;
    const srcUser = src && isRecord(src["user"],) ? src["user"] : null;
    const srcParticipant = srcChar && isRecord(srcChar["participant"],) ? srcChar["participant"] : null;
    const isUser = entry.is_human;
    pending.push({
      role: isUser ? MessageRole.User : MessageRole.Character,
      speaker: firstString(entry.name, entry.sender_name, src?.["name"], srcUser?.["name"],) ??
        (isUser ? "User" : "Character"),
      isUser,
      content,
      timestamp: entry.send_date ?? entry.created_at ?? entry.create_time ?? entry.timestamp ?? entry.createdAt,
      visibility: MessageVisibility.Visible,
      sourceId: stringField(entry.id,) ?? stringField(entry.uuid,) ?? undefined,
      modelId: firstString(srcChar?.["name"], srcParticipant?.["name"],),
    },);
  }

  const warnings: string[] = [ATTACHMENTS_WARNING,];
  if (lossy) { warnings.push("Character.AI source/attachment metadata was not fully imported.",); }

  const charObj = isRecord(doc.character,) ? doc.character : (isRecord(doc.info,) ? doc.info : null);
  return {
    format: "characterai",
    name:
      firstString(doc.name, doc.title, charObj?.name, charObj?.character_name, filename?.replace(/\\.[^.]*$/, "",),) ??
        "Imported chat",
    type: ChatType.Direct,
    mode: ChatMode.Direct,
    authorNote: null,
    messages: finalizeMessages(pending,),
    skipped,
    warnings,
  };
}

/** @returns true when doc looks like a Chub chat export. */
function looksLikeChub(doc: Record<string, unknown>,): boolean {
  if (!Array.isArray(doc.messages,) || doc.messages.length === 0) { return false; }
  if (looksLikeOpenWebUiChat(doc,) || looksLikeJan(doc,)) { return false; }
  const hasChubMarker = "characterId" in doc || "chatBranchId" in doc || "anonymizedId" in doc ||
    "projectId" in doc || "fullPath" in doc;

  if (!hasChubMarker) { return false; }
  return doc.messages.some((m,) => isRecord(m,) && typeof m.role === "string" && ("content" in m || "text" in m));
}

/** Parse a Chub chat export. */
function parseChub(doc: Record<string, unknown>, filename?: string,): ImportedChat | null {
  if (!looksLikeChub(doc,)) { return null; }
  const raw = doc.messages as unknown[];
  const pending: PendingMessage[] = [];
  let skipped = 0;
  let lossy = false;

  for (const entry of raw) {
    if (pending.length > MAX_IMPORT_MESSAGES) { break; }
    if (!isRecord(entry,)) {
      skipped += 1;
      continue;
    }

    const roleInfo = commonRole(entry.role,);
    if (roleInfo === null) {
      skipped += 1;
      continue;
    }

    const contentResult = readGenericContent(entry.content ?? entry.text,);
    if (contentResult.lossy) { lossy = true; }
    if (contentResult.content === null) {
      skipped += 1;
      continue;
    }

    pending.push({
      role: roleInfo.role,
      speaker: trimmed(entry.name,) ?? (roleInfo.isUser ? "User" : "Character"),
      isUser: roleInfo.isUser,
      content: contentResult.content,
      timestamp: entry.createdAt ?? entry.created_at ?? entry.timestamp ?? entry.updatedAt,
      visibility: MessageVisibility.Visible,
      sourceId: stringField(entry.id,) ?? undefined,
      modelId: firstString(entry.modelId, entry.model,),
    },);
  }

  const warnings: string[] = [ATTACHMENTS_WARNING, STATUS_WARNING,];
  if (lossy) { warnings.push("Some Chub message blocks (tool calls/metadata) were not imported.",); }

  return {
    format: "chub",
    name: firstString(doc.name, doc.title, filename?.replace(/\\.[^.]*$/, "",),) ?? "Imported chat",
    type: ChatType.Direct,
    mode: ChatMode.Direct,
    authorNote: null,
    messages: finalizeMessages(pending,),
    skipped,
    warnings,
  };
}

/** @returns true when doc looks like a generic role+content chat export (Agnaistic/common). */
function looksLikeGenericRoleChat(doc: Record<string, unknown>,): boolean {
  if (!Array.isArray(doc.messages,) || doc.messages.length === 0) { return false; }
  if (looksLikeOpenWebUiChat(doc,)) { return false; }
  if (isRecord(doc.chat,) && Array.isArray(doc.messages,)) { return false; } // loop-lore
  const agnai = typeof doc.kind === "string" && doc.kind.toLowerCase().includes("agnai",);
  const hasRoleMessages = doc.messages.some((m,) => {
    if (!isRecord(m,)) { return false; }
    const role = commonRole(m.role,);
    const hasContent = typeof m.content === "string" || typeof m.msg === "string" || typeof m.text === "string" ||
      Array.isArray(m.content,);

    return role !== null && hasContent;
  },);

  if (agnai && hasRoleMessages) { return true; }
  const hasAgnaisticMsg = doc.messages.some((m,) =>
    isRecord(m,) && typeof m.msg === "string" && ("userId" in m || "characterId" in m)
  );

  if (hasAgnaisticMsg) { return true; }
  return hasRoleMessages;
}

/** Parse a generic/Agnaistic role+content chat export. */
function parseGenericRoleChat(doc: Record<string, unknown>, filename?: string,): ImportedChat | null {
  if (!looksLikeGenericRoleChat(doc,)) { return null; }
  const raw = doc.messages as unknown[];
  const pending: PendingMessage[] = [];
  let skipped = 0;
  let lossy = false;

  for (const entry of raw) {
    if (pending.length > MAX_IMPORT_MESSAGES) { break; }
    if (!isRecord(entry,)) {
      skipped += 1;
      continue;
    }

    const roleInfo = commonRole(entry.role,);
    if (roleInfo === null) {
      skipped += 1;
      continue;
    }

    const contentResult = readGenericContent(entry.msg ?? entry.content ?? entry.text,);
    if (contentResult.lossy) { lossy = true; }
    if (contentResult.content === null) {
      skipped += 1;
      continue;
    }

    const isUser = roleInfo.isUser ||
      (entry.userId !== undefined && entry.characterId === undefined && entry.role === undefined);

    pending.push({
      role: isUser ? MessageRole.User : roleInfo.role,
      speaker: trimmed(entry.name,) ?? (isUser ? "User" : "Character"),
      isUser,
      content: contentResult.content,
      timestamp: entry.createdAt ?? entry.created_at ?? entry.timestamp ?? entry.send_date ?? entry.time,
      visibility: MessageVisibility.Visible,
      sourceId: stringField(entry.id,) ?? stringField(entry._id,) ?? undefined,
      modelId: firstString(entry.modelId, entry.model,),
    },);
  }

  const warnings: string[] = [ATTACHMENTS_WARNING,];
  if (lossy) { warnings.push("Some message blocks (tool calls/attachments/metadata) were not imported.",); }

  return {
    format: "agnaistic",
    name: firstString(doc.name, doc.title, doc.chatTitle, filename?.replace(/\\.[^.]*$/, "",),) ?? "Imported chat",
    type: ChatType.Direct,
    mode: ChatMode.Direct,
    authorNote: null,
    messages: finalizeMessages(pending,),
    skipped,
    warnings,
  };
}

/** Parse JSONL where each line is a role+content message (generic/common). */
function parseGenericRoleJsonl(lines: string[], filename?: string,): ImportedChat | null {
  const pending: PendingMessage[] = [];
  let skipped = 0;
  let sawMessage = false;
  let lossy = false;

  for (const line of lines) {
    if (pending.length > MAX_IMPORT_MESSAGES) { break; }
    if (line.trim() === "") { continue; }
    const parsed = safeJsonParse<unknown>(line,);
    if (!parsed.ok || !isRecord(parsed.value,)) {
      skipped += 1;
      continue;
    }

    const entry = parsed.value;
    const roleInfo = commonRole(entry.role,);
    const contentResult = readGenericContent(entry.msg ?? entry.content ?? entry.text ?? entry.mes,);
    if (roleInfo === null || contentResult.content === null) {
      // Metadata/header line or unknown shape.
      if ("role" in entry || "content" in entry || "msg" in entry) { skipped += 1; }
      continue;
    }

    sawMessage = true;
    if (contentResult.lossy) { lossy = true; }
    pending.push({
      role: roleInfo.role,
      speaker: trimmed(entry.name,) ?? (roleInfo.isUser ? "User" : "Character"),
      isUser: roleInfo.isUser,
      content: contentResult.content,
      timestamp: entry.createdAt ?? entry.created_at ?? entry.timestamp ?? entry.send_date ?? entry.time,
      visibility: MessageVisibility.Visible,
      sourceId: stringField(entry.id,) ?? undefined,
      modelId: firstString(entry.modelId, entry.model,),
    },);
  }

  if (!sawMessage || pending.length === 0) { return null; }

  const warnings: string[] = [ATTACHMENTS_WARNING,];
  if (lossy) { warnings.push("Some message blocks (tool calls/attachments/metadata) were not imported.",); }

  return {
    format: "agnaistic",
    name: filename ? filename.replace(/\\.[^.]*$/, "",) : "Imported chat",
    type: ChatType.Direct,
    mode: ChatMode.Direct,
    authorNote: null,
    messages: finalizeMessages(pending,),
    skipped,
    warnings,
  };
}

/** Parse a top-level JSON array chat export (Character.AI/simple formats). */
function parseTopLevelArray(doc: unknown[], filename?: string,): ImportedChat | null {
  return parseCharacterAi(doc, filename,);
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
  const topArray = whole.ok && Array.isArray(whole.value,) ? (whole.value as unknown[]) : null;

  const imported = (doc
    ? (parseOpenWebUIChat(doc, filename,) ?? parseLoopLoreExport(doc,) ?? parseKobold(doc, filename,) ??
      parseRisuAi(doc, filename,) ?? parseCharacterAi(doc, filename,) ?? parseJan(doc, filename,) ??
      parseChub(doc, filename,) ?? parseGenericRoleChat(doc, filename,))
    : null) ??
    (topArray ? parseTopLevelArray(topArray, filename,) : null) ??
    parseSillyTavernJsonl(text.split(/\r?\n/,), filename,) ??
    parseGenericRoleJsonl(text.split(/\r?\n/,), filename,);

  if (!imported) {
    return {
      ok: false,
      error:
        "Unrecognized chat file. Expected a loop-lore JSON export, SillyTavern JSONL, or a supported chat app export (Kobold/Jan/RisuAI/Character.AI/Chub/Agnaistic JSON).",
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

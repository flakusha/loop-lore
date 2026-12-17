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
  const imported = (whole.ok && isRecord(whole.value,) ? parseLoopLoreExport(whole.value,) : null) ??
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

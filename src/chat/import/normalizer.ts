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
import { finalizeMessages, type PendingMessage, } from "./timestamps";
import type { ImportedAttachment, ImportedChat, ImportParseResult, } from "./types";

/** Hard cap on the uploaded file, enforced server-side before parsing. */
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
/** Hard cap on imported messages; a longer transcript is rejected whole. */
export const MAX_IMPORT_MESSAGES = 5000;

const ATTACHMENTS_WARNING = "Attachments are not imported (v1).";
/** Cap on restored attachments per message; the excess is counted as skipped. */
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
 * @param value - untrusted JSON value
 * @returns the value when it is a finite number, else null
 */
function numberField(value: unknown,): number | null {
  return typeof value === "number" && Number.isFinite(value,) ? value : null;
}

/**
 * Parse an untrusted `attachments` field into importable metadata.
 *
 * Asset ids are references only: nothing is created here and ownership is
 * re-checked when restoring. Malformed records and overflow past the cap are
 * counted so the caller can fold them into the skipped total.
 * @param value - untrusted `attachments` field
 * @returns accepted attachments plus the dropped count
 */
function parseAttachments(value: unknown,): { attachments: ImportedAttachment[]; skipped: number } {
  if (!Array.isArray(value,)) { return { attachments: [], skipped: 0, }; }
  const attachments: ImportedAttachment[] = [];
  let skipped = 0;
  for (const entry of value) {
    const assetId = isRecord(entry,) ? stringField(entry.assetId,) : null;
    if (assetId === null || assetId.trim() === "" || attachments.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
      skipped += 1;
      continue;
    }

    const order = numberField(entry.order,);
    const caption = stringField(entry.caption,);
    const label = stringField(entry.label,);
    attachments.push({
      assetId,
      ...(order === null ? {} : { order, }),
      ...(caption === null ? {} : { caption, }),
      ...(label === null ? {} : { label, }),
    },);
  }

  return { attachments, skipped, };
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
    skipped += attachmentParse.skipped;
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
      tokenCount: numberField(entry.token_count,) ?? numberField(entry.token_count_total,),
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
    messages: finalizeMessages(pending,),
    skipped,
    warnings: [
      ...(missingVisibility ? [VISIBILITY_WARNING,] : []),
      STATUS_WARNING,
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

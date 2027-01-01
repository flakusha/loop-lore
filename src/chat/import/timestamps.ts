// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Timestamp normalization for chat import: source timestamps become a
 * distinct, increasing SQLite UTC sequence so message order survives.
 */
import { toDate, } from "../../utils/date";
import type { ImportedMessage, } from "./types";

const SQLITE_UTC = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/** A message before its timestamp is normalized. */
export interface PendingMessage {
  role: ImportedMessage["role"];
  speaker: string;
  isUser: boolean;
  content: string;
  timestamp: unknown;
  visibility: ImportedMessage["visibility"];
  sourceId?: ImportedMessage["sourceId"];
  parentId?: ImportedMessage["parentId"];
  modelId?: ImportedMessage["modelId"];
  tokenCount?: ImportedMessage["tokenCount"];
  attachments?: ImportedMessage["attachments"];
}

/**
 * Epoch milliseconds for a SillyTavern `send_date` / loop-lore `created_at`.
 *
 * Zone-less SQLite timestamps are pinned to UTC (the storage convention);
 * numbers are accepted as seconds or milliseconds.
 * @param value - number or date string
 * @returns epoch ms, or null when unparseable
 */
export function parseTimestamp(value: unknown,): number | null {
  if (typeof value === "number" && Number.isFinite(value,)) {
    return value < 1e12 ? value * 1000 : value;
  }

  const text = typeof value === "string" ? value.trim() : "";
  if (!text) { return null; }
  const iso = SQLITE_UTC.test(text,) ? `${text.replace(" ", "T",)}Z` : text;
  const ms = toDate(iso,).getTime();
  return Number.isNaN(ms,) ? null : ms;
}

/**
 * @param ms - epoch milliseconds
 * @returns the SQLite UTC text form (`YYYY-MM-DD HH:MM:SS`)
 */
export function formatSqliteUtc(ms: number,): string {
  return toDate(ms,).toISOString().slice(0, 19,).replace("T", " ",);
}

/**
 * Normalize an untrusted timestamp to SQLite UTC text, or null. Used for
 * the chat-level `created_at` carried by a loop-lore export.
 * @param value - number or date string from the export
 * @returns SQLite UTC text, or null when unparseable
 */
export function toSqliteUtc(value: unknown,): string | null {
  const ms = parseTimestamp(value,);
  return ms === null ? null : formatSqliteUtc(ms,);
}

/**
 * Assign each message a distinct, increasing timestamp in file order.
 *
 * Preserves the source instant when it is already later than its predecessor;
 * a missing or out-of-order value is nudged one second forward so message
 * ordering (queries sort on `created_at` only) survives the round trip.
 * @param pending - messages in file order
 * @returns finalized messages
 */
export function finalizeMessages(pending: PendingMessage[],): ImportedMessage[] {
  const first = parseTimestamp(pending[0]?.timestamp,);
  let previous = (first ?? Date.now() - pending.length * 1000) - 1000;
  const out: ImportedMessage[] = [];
  for (const message of pending) {
    const parsed = parseTimestamp(message.timestamp,);
    let ms = parsed ?? previous + 1000;
    if (ms <= previous) { ms = previous + 1000; }
    previous = ms;
    out.push({
      role: message.role,
      speaker: message.speaker,
      isUser: message.isUser,
      content: message.content,
      createdAt: formatSqliteUtc(ms,),
      visibility: message.visibility,
      sourceId: message.sourceId,
      parentId: message.parentId,
      modelId: message.modelId,
      tokenCount: message.tokenCount,
      attachments: message.attachments,
    },);
  }

  return out;
}

/**
 * Repair the output parent graph in place: duplicate source ids keep the
 * last entry, dangling/self parents become root, and cycles break at the
 * link that would revisit an already-seen id (seen-guard point).
 * @param pending - pending messages about to be finalized
 * @returns the number of parent links repaired
 */
export function repairOpenWebUiParentGraph(pending: PendingMessage[],): number {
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

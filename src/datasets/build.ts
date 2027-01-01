// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Deterministic chat-derived SFT builder (D1).
 *
 * Pure: takes resolved message rows, filters ineligible entries, sorts by
 * created_at then message id (independent of DB row order), pairs each
 * user/assistant(character) exchange, and fingerprints the canonical payload
 * with BLAKE3.
 */
import { MessageContentType, MessageRole, MessageStatus, MessageVisibility, } from "../db/enums";
import { hashText, } from "../rag/ingest/hash";
import { isRecord, safeJsonStringify, } from "../utils";
import {
  DATASET_FORMAT,
  DATASET_VERSION,
  type DatasetManifest,
  DatasetValidationError,
  ENCRYPTED_PLACEHOLDER,
  MAX_DATASET_ROWS,
  MAX_ID_CHARS,
  type SftRow,
  validateDatasetManifest,
  validateSftRows,
} from "./types";

/** Resolved source message row consumed by the pure builder. */
export interface DatasetSourceMessage {
  id: string;
  role: string;
  content: string;
  created_at: string;
  status: string;
  visibility: string;
  content_type: string;
}

/** Result of one deterministic chat build. */
export interface BuiltSftDataset {
  manifest: DatasetManifest;
  rows: SftRow[];
}

const ALLOWED_CONTENT_TYPES = new Set<string>([
  MessageContentType.Text,
  MessageContentType.Action,
  MessageContentType.Narration,
  MessageContentType.Continuation,
],);

function compareCodePoint(a: string, b: string,): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareMessages(a: DatasetSourceMessage, b: DatasetSourceMessage,): number {
  return compareCodePoint(a.created_at, b.created_at,) || compareCodePoint(a.id, b.id,);
}

function isEligible(message: DatasetSourceMessage,): boolean {
  if (message.status !== MessageStatus.Confirmed) { return false; }
  if (message.visibility !== MessageVisibility.Visible) { return false; }
  if (
    message.role !== MessageRole.User &&
    message.role !== MessageRole.Assistant &&
    message.role !== MessageRole.Character
  ) {
    return false;
  }

  if (!ALLOWED_CONTENT_TYPES.has(message.content_type,)) { return false; }
  if (typeof message.id !== "string" || message.id.trim() === "") { return false; }
  if (typeof message.content !== "string" || message.content.trim() === "") { return false; }
  if (message.content.trim() === ENCRYPTED_PLACEHOLDER) { return false; }
  return true;
}

function rowIdFor(chatId: string, userId: string, assistantId: string,): string {
  const digest = hashText(`${chatId}\u0000${userId}\u0000${assistantId}`,);
  return `sft_${digest.slice(0, 32,)}`;
}

/**
 * Canonical JSON with recursively sorted object keys; used for stable hashes.
 * @throws {DatasetValidationError} on unsupported values (undefined, functions, ...)
 */
export function canonicalJson(value: unknown,): string {
  if (value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number") {
    const encoded = safeJsonStringify(value,);
    if (!encoded.ok) { throw new DatasetValidationError("fingerprint input could not be serialized",); }
    return encoded.value;
  }

  if (Array.isArray(value,)) {
    return `[${value.map((entry,) => canonicalJson(entry,)).join(",",)}]`;
  }

  if (isRecord(value,)) {
    const keys = Object.keys(value,).sort(compareCodePoint,);
    const entries = keys.map((key,) => `${canonicalJson(key,)}:${canonicalJson(value[key],)}`);
    return `{${entries.join(",",)}}`;
  }

  throw new DatasetValidationError("fingerprint input contains an unsupported JSON value",);
}

/** Deterministic manifest fields covered by the fingerprint. */
export interface DatasetFingerprintInput {
  version: typeof DATASET_VERSION;
  format: typeof DATASET_FORMAT;
  chatId: string;
  rowCount: number;
  rows: SftRow[];
}

/**
 * BLAKE3 fingerprint over the canonical manifest+rows payload (no timestamps).
 * @param chatId - source chat id
 * @param rows - validated SFT rows in deterministic order
 * @returns 64-character lowercase hex digest
 */
export function computeDatasetFingerprint(chatId: string, rows: readonly SftRow[],): string {
  const payload: DatasetFingerprintInput = {
    version: DATASET_VERSION,
    format: DATASET_FORMAT,
    chatId,
    rowCount: rows.length,
    rows: Array.from(rows,),
  };

  return hashText(canonicalJson(payload,),);
}

/**
 * Build deterministic SFT rows + manifest from resolved chat messages.
 * @throws {DatasetValidationError} when the chat id or rows violate bounds/contract
 */
export function buildSftDataset(chatId: string, messages: readonly DatasetSourceMessage[],): BuiltSftDataset {
  if (typeof chatId !== "string" || chatId === "" || chatId.trim() !== chatId || chatId.length > MAX_ID_CHARS) {
    throw new DatasetValidationError("chatId must be a non-empty identifier",);
  }

  const eligible = Array.from(messages,).filter(isEligible,).sort(compareMessages,);
  const rows: SftRow[] = [];
  let pendingUser: DatasetSourceMessage | undefined;

  for (const message of eligible) {
    if (message.role === MessageRole.User) {
      pendingUser = message;
      continue;
    }

    if (!pendingUser) { continue; }
    const user = pendingUser;
    pendingUser = undefined;
    if (rows.length >= MAX_DATASET_ROWS) {
      throw new DatasetValidationError(`dataset exceeds ${MAX_DATASET_ROWS} rows`,);
    }

    rows.push({
      id: rowIdFor(chatId, user.id, message.id,),
      type: DATASET_FORMAT,
      messages: [
        { role: "user", content: user.content, },
        { role: "assistant", content: message.content, },
      ],
      source: { chatId, messageIds: [user.id, message.id,], },
    },);
  }

  const validatedRows = validateSftRows(rows, "build",);
  const manifest: DatasetManifest = {
    version: DATASET_VERSION,
    format: DATASET_FORMAT,
    chatId,
    rowCount: validatedRows.length,
    fingerprint: computeDatasetFingerprint(chatId, validatedRows,),
  };

  validateDatasetManifest(manifest,);
  return { manifest, rows: validatedRows, };
}

/**
 * Validate a manifest + row list together: counts, chat provenance, unique ids,
 * and fingerprint match.
 * @throws {DatasetValidationError} when the envelope or fingerprint is invalid
 */
export function validateDatasetExport(
  manifestValue: unknown,
  rowsValue: unknown,
): { manifest: DatasetManifest; rows: SftRow[] } {
  const manifest = validateDatasetManifest(manifestValue,);
  const rows = validateSftRows(rowsValue,);
  if (rows.length !== manifest.rowCount) {
    throw new DatasetValidationError(
      `manifest.rowCount (${manifest.rowCount}) does not match rows (${rows.length})`,
    );
  }

  for (const row of rows) {
    if (row.source.chatId !== manifest.chatId) {
      throw new DatasetValidationError(`row ${row.id}: source chat does not match manifest chatId`,);
    }
  }

  const expected = computeDatasetFingerprint(manifest.chatId, rows,);
  if (expected !== manifest.fingerprint) {
    throw new DatasetValidationError("manifest.fingerprint does not match rows",);
  }

  return { manifest, rows, };
}

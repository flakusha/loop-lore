// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Training dataset contract for deterministic chat-derived exports.
 *
 * D1 covers the SFT envelope/row contract and strict JSONL helpers only: no
 * persistence, training provider, or preference-pair extraction yet.
 */
import { isRecord, safeJsonParse, safeJsonStringify, } from "../utils";

/** Contract version carried in every manifest. */
export const DATASET_VERSION = 1 as const;
/** Only SFT is defined at D1; DPO/other formats must bump the contract. */
export const DATASET_FORMAT = "sft" as const;
/** Hard row cap for one export/parse. */
export const MAX_DATASET_ROWS = 10_000;
/** Hard cap for a `messageIds` subset request. */
export const MAX_DATASET_MESSAGE_IDS = 1_000;
/** Hard cap for messages in a single row. */
export const MAX_ROW_MESSAGES = 8;
/** Hard cap for one message body. */
export const MAX_MESSAGE_CHARS = 64_000;
/** Hard cap for one identifier field. */
export const MAX_ID_CHARS = 128;
/** Hard cap for one serialized JSONL line. */
export const MAX_JSONL_LINE_CHARS = 1_000_000;
/** Hard cap for a whole serialized JSONL payload. */
export const MAX_JSONL_CHARS = 32 * 1024 * 1024;
/** Rendered content used when a stored message cannot be decrypted/decoded. */
export const ENCRYPTED_PLACEHOLDER = "[Encrypted — unable to decrypt]";

/** Contract format literal. */
export type DatasetFormat = typeof DATASET_FORMAT;

/** SFT conversation roles (character rows map to assistant). */
export type SftMessageRole = "user" | "assistant";

/** One turn in an SFT row. */
export interface SftMessage {
  role: SftMessageRole;
  content: string;
}

/** Row provenance pointing back at the source chat and messages. */
export interface DatasetRowSource {
  chatId: string;
  messageIds: string[];
}

/** One SFT training row. */
export interface SftRow {
  id: string;
  type: DatasetFormat;
  messages: SftMessage[];
  source: DatasetRowSource;
}

/** Deterministic export manifest. */
export interface DatasetManifest {
  version: typeof DATASET_VERSION;
  format: DatasetFormat;
  chatId: string;
  rowCount: number;
  /** BLAKE3 hex digest over version/format/chatId/rowCount/rows. */
  fingerprint: string;
}

/** Thrown when a dataset payload violates the bounded contract. */
export class DatasetValidationError extends Error {
  constructor(message: string,) {
    super(message,);
    this.name = "DatasetValidationError";
  }
}

function fail(message: string,): never {
  throw new DatasetValidationError(message,);
}

function assertExactKeys(value: Record<string, unknown>, keys: readonly string[], context: string,): void {
  const allowed = new Set(keys,);
  for (const key of Object.keys(value,)) {
    if (!allowed.has(key,)) {
      fail(`${context}: unknown field "${key}"`,);
    }
  }

  for (const key of keys) {
    if (!(key in value)) {
      fail(`${context}: missing field "${key}"`,);
    }
  }
}

function assertId(value: unknown, context: string,): string {
  if (typeof value !== "string" || value === "" || value.trim() !== value || value.length > MAX_ID_CHARS) {
    fail(`${context}: must be a non-empty identifier (max ${MAX_ID_CHARS} chars)`,);
  }

  if (/[\u0000-\u001f]/.test(value,)) {
    fail(`${context}: must not contain control characters`,);
  }

  return value;
}

function assertBoundedString(value: unknown, max: number, context: string,): string {
  if (typeof value !== "string") {
    fail(`${context}: must be a string`,);
  }

  if (value.length > max) {
    fail(`${context}: exceeds ${max} characters`,);
  }

  return value;
}

/**
 * Validate one SFT row at the contract boundary.
 * @throws {DatasetValidationError} when fields are missing, unknown, or out of bounds
 */
export function validateSftRow(value: unknown, context = "row",): SftRow {
  if (!isRecord(value,)) {
    fail(`${context}: must be an object`,);
  }

  assertExactKeys(value, ["id", "type", "messages", "source",], context,);
  const id = assertId(value["id"], `${context}.id`,);
  if (value["type"] !== DATASET_FORMAT) {
    fail(`${context}.type: must be "${DATASET_FORMAT}"`,);
  }

  const rawMessages = value["messages"];
  if (!Array.isArray(rawMessages,)) {
    fail(`${context}.messages: must be an array`,);
  }

  if (rawMessages.length < 2 || rawMessages.length > MAX_ROW_MESSAGES || rawMessages.length % 2 !== 0) {
    fail(`${context}.messages: must contain 2-${MAX_ROW_MESSAGES} messages forming user/assistant pairs`,);
  }

  const messages: SftMessage[] = [];
  for (let i = 0; i < rawMessages.length; i++) {
    const raw = rawMessages[i];
    const msgCtx = `${context}.messages[${i}]`;
    if (!isRecord(raw,)) {
      fail(`${msgCtx}: must be an object`,);
    }

    assertExactKeys(raw, ["role", "content",], msgCtx,);
    const expectedRole = i % 2 === 0 ? "user" : "assistant";
    if (raw["role"] !== expectedRole) {
      fail(`${msgCtx}.role: expected "${expectedRole}"`,);
    }

    const content = assertBoundedString(raw["content"], MAX_MESSAGE_CHARS, `${msgCtx}.content`,);
    if (content.trim() === "") {
      fail(`${msgCtx}.content: must be non-empty`,);
    }

    if (content.trim() === ENCRYPTED_PLACEHOLDER) {
      fail(`${msgCtx}.content: unresolved encrypted placeholder is not trainable`,);
    }

    messages.push({ role: expectedRole, content, },);
  }

  const source = value["source"];
  if (!isRecord(source,)) {
    fail(`${context}.source: must be an object`,);
  }

  assertExactKeys(source, ["chatId", "messageIds",], `${context}.source`,);
  const chatId = assertId(source["chatId"], `${context}.source.chatId`,);
  const messageIds = source["messageIds"];
  if (!Array.isArray(messageIds,)) {
    fail(`${context}.source.messageIds: must be an array`,);
  }

  if (messageIds.length !== messages.length) {
    fail(`${context}.source.messageIds: must match messages length`,);
  }

  const validatedIds = messageIds.map((entry, i,) => assertId(entry, `${context}.source.messageIds[${i}]`,));
  if (new Set(validatedIds,).size !== validatedIds.length) {
    fail(`${context}.source.messageIds: must not contain duplicates`,);
  }

  return {
    id,
    type: DATASET_FORMAT,
    messages,
    source: { chatId, messageIds: validatedIds, },
  };
}

/**
 * Validate a row list: bounded count, each row valid, unique row ids.
 * @throws {DatasetValidationError} when the list or any row violates the contract
 */
export function validateSftRows(value: unknown, context = "rows",): SftRow[] {
  if (!Array.isArray(value,)) {
    fail(`${context}: must be an array`,);
  }

  if (value.length > MAX_DATASET_ROWS) {
    fail(`${context}: exceeds ${MAX_DATASET_ROWS} rows`,);
  }

  const rows: SftRow[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const row = validateSftRow(value[i], `${context}[${i}]`,);
    if (seen.has(row.id,)) {
      fail(`${context}[${i}]: duplicate row id "${row.id}"`,);
    }

    seen.add(row.id,);
    rows.push(row,);
  }

  return rows;
}

/**
 * Validate a dataset manifest object (structure only; fingerprint verification
 * lives beside the builder).
 * @throws {DatasetValidationError} when fields are missing, unknown, or out of bounds
 */
export function validateDatasetManifest(value: unknown, context = "manifest",): DatasetManifest {
  if (!isRecord(value,)) {
    fail(`${context}: must be an object`,);
  }

  assertExactKeys(value, ["version", "format", "chatId", "rowCount", "fingerprint",], context,);
  if (value["version"] !== DATASET_VERSION) {
    fail(`${context}.version: must be ${DATASET_VERSION}`,);
  }

  if (value["format"] !== DATASET_FORMAT) {
    fail(`${context}.format: must be "${DATASET_FORMAT}"`,);
  }

  const chatId = assertId(value["chatId"], `${context}.chatId`,);
  const rowCount = value["rowCount"];
  if (typeof rowCount !== "number" || !Number.isInteger(rowCount,) || rowCount < 0 || rowCount > MAX_DATASET_ROWS) {
    fail(`${context}.rowCount: must be an integer in 0-${MAX_DATASET_ROWS}`,);
  }

  const fingerprint = value["fingerprint"];
  if (typeof fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(fingerprint,)) {
    fail(`${context}.fingerprint: must be a 64-character lowercase hex digest`,);
  }

  return { version: DATASET_VERSION, format: DATASET_FORMAT, chatId, rowCount, fingerprint, };
}

/**
 * Serialize validated rows as strict newline-terminated JSONL.
 * @throws {DatasetValidationError} when rows are invalid or the payload is oversized
 */
export function serializeSftJsonl(rows: readonly SftRow[],): string {
  const validated = validateSftRows(rows,);
  if (validated.length === 0) { return ""; }
  const lines: string[] = [];
  let total = 0;
  for (const row of validated) {
    const serialized = safeJsonStringify(row,);
    if (!serialized.ok) {
      throw new DatasetValidationError(`row ${row.id}: could not serialize`,);
    }

    const line = serialized.value;
    total += line.length + 1;
    if (line.length > MAX_JSONL_LINE_CHARS) {
      throw new DatasetValidationError(`row ${row.id}: serialized line exceeds ${MAX_JSONL_LINE_CHARS} characters`,);
    }

    if (total > MAX_JSONL_CHARS) {
      throw new DatasetValidationError(`JSONL payload exceeds ${MAX_JSONL_CHARS} characters`,);
    }

    lines.push(line,);
  }

  return `${lines.join("\n",)}\n`;
}

/**
 * Parse and validate strict JSONL rows (rejects malformed JSON, unknown
 * fields, duplicate ids, blank lines, and oversized inputs).
 * @throws {DatasetValidationError} when the payload violates the contract
 */
export function parseSftJsonl(text: string,): SftRow[] {
  if (typeof text !== "string") {
    fail("jsonl: must be a string",);
  }

  if (text.length > MAX_JSONL_CHARS) {
    fail(`jsonl: exceeds ${MAX_JSONL_CHARS} characters`,);
  }

  if (text === "") { return []; }
  let body = text;
  if (body.endsWith("\n",)) { body = body.slice(0, -1,); }
  if (body === "") { return []; }
  const lines = body.split("\n",);
  if (lines.length > MAX_DATASET_ROWS) {
    fail(`jsonl: exceeds ${MAX_DATASET_ROWS} rows`,);
  }

  const rows: SftRow[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "") {
      fail(`jsonl line ${i + 1}: blank lines are not allowed`,);
    }

    if (line.length > MAX_JSONL_LINE_CHARS) {
      fail(`jsonl line ${i + 1}: exceeds ${MAX_JSONL_LINE_CHARS} characters`,);
    }

    const parsed = safeJsonParse(line,);
    if (!parsed.ok) {
      fail(`jsonl line ${i + 1}: malformed JSON`,);
    }

    const row = validateSftRow(parsed.value, `jsonl line ${i + 1}`,);
    if (seen.has(row.id,)) {
      fail(`jsonl line ${i + 1}: duplicate row id "${row.id}"`,);
    }

    seen.add(row.id,);
    rows.push(row,);
  }

  return rows;
}

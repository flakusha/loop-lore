// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 286

import type { Database, } from "bun:sqlite";
import type { Kysely, } from "kysely";
import fs from "node:fs";
import path from "node:path";
import type { DB, } from "../db/schema";
import {
  type OpenWebUiKnowledgeReembedPlan,
  reembedOpenWebUiKnowledgeFromDb,
} from "../integrations/openwebui-import/knowledge-reembed";
import { embedText, } from "../memory/embed-provider";
import { hashText, } from "./ingest/hash";
import { ingestRagDocument, } from "./ingest/ingest";
import type { EmbedFn, IngestOptions, RagDocumentInput, RagScope, } from "./ingest/types";

/**
 * Structural mirror of S7's `OpenWebUiKnowledgeSourceRecord`
 * (`src/integrations/openwebui-import/knowledge-reembed.ts`). This branch does
 * not carry the openwebui-import modules, so the shape is duck-typed here;
 * swap for the real import once the S7 branch lands.
 */
export interface OpenWebUiKnowledgeSourceRecord {
  kind?: string;
  source?: string;
  sourceFileId?: string;
  sourceId?: string;
  sourceTable?: string;
  sourceKnowledgeId?: string | null;
  sourceKnowledgeName?: string | null;
  linkedKnowledgeIds?: string[];
  linkedKnowledgeNames?: Array<string | null>;
  sourceUserId?: string | null;
  filename?: string | null;
  title?: string | null;
  resolvedPath?: string;
  sourceResolvedPath?: string;
  relativePath?: string;
  sizeBytes?: number;
  sha256?: string;
  hash?: string | null;
  mimeType?: string | null;
  fileRef?: string | null;
  status?: string;
}

/** Structural mirror of S7's `OpenWebUiKnowledgeIngestResult`. */
export interface OpenWebUiKnowledgeIngestResult {
  status: "ingested" | "skipped" | "failed";
  chunks?: number;
  embeddingIds?: string[];
  reason?: string;
}

/** Structural mirror of S7's `OpenWebUiKnowledgeIngestFn`. */
export type OpenWebUiKnowledgeIngestFn = (
  record: OpenWebUiKnowledgeSourceRecord,
) => Promise<OpenWebUiKnowledgeIngestResult>;

export interface CreateOpenWebUiKnowledgeIngestOptions {
  db: Kysely<DB>;
  sourceRoot: string;
  embed?: EmbedFn;
  /**
   * Retrieval scope for ingested documents: a constant, or a per-record
   * resolver (e.g. mapping the OpenWebUI source user to a loop-lore user).
   * Omitted = unscoped documents (previous behaviour).
   */
  scope?: RagScope | ((record: OpenWebUiKnowledgeSourceRecord,) => RagScope | undefined);
  /** Maximum source file size in bytes. Defaults to 1 MiB. */
  maxBytes?: number;
  model?: string;
  maxChunkChars?: number;
  overlapChars?: number;
}

const DEFAULT_MAX_BYTES = 1024 * 1024;

const TEXT_EXTENSIONS: Record<string, true> = {
  ".txt": true,
  ".text": true,
  ".md": true,
  ".markdown": true,
  ".rst": true,
  ".json": true,
  ".jsonl": true,
  ".ndjson": true,
  ".csv": true,
  ".tsv": true,
  ".yaml": true,
  ".yml": true,
  ".toml": true,
  ".ini": true,
  ".cfg": true,
  ".log": true,
  ".xml": true,
  ".html": true,
  ".htm": true,
  ".css": true,
  ".js": true,
  ".ts": true,
  ".sql": true,
};

const TEXT_APPLICATION_MIMES: Record<string, true> = {
  "application/json": true,
  "application/x-ndjson": true,
  "application/xml": true,
  "application/javascript": true,
  "application/x-javascript": true,
  "application/yaml": true,
  "application/x-yaml": true,
  "application/toml": true,
  "application/sql": true,
};

function textValue(value: unknown,): string | null {
  if (typeof value !== "string") { return null; }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function isAllowedTextType(filePath: string, mimeType: string | null,): boolean {
  const ext = path.extname(filePath,).toLowerCase();
  if (!mimeType) { return TEXT_EXTENSIONS[ext] === true; }
  const normalized = mimeType.split(";",)[0]!.trim().toLowerCase();
  if (!normalized) { return TEXT_EXTENSIONS[ext] === true; }
  if (normalized === "application/octet-stream") { return TEXT_EXTENSIONS[ext] === true; }
  const textMime = normalized.startsWith("text/",) ||
    normalized.endsWith("+json",) || normalized.endsWith("+xml",) ||
    TEXT_APPLICATION_MIMES[normalized] === true;

  if (!textMime) { return false; }
  return ext === "" || TEXT_EXTENSIONS[ext] === true;
}

/**
 * Create the S7 OpenWebUI knowledge re-embed ingest callback.
 *
 * Reads only record source text files confined under `sourceRoot` (extension/
 * mime allowlist, UTF-8 decode, size cap) and hands them to
 * `ingestRagDocument`. Never touches `vector_db`, HNSW, or secret columns, and
 * never throws for a bad record so a batch can continue.
 */
export function createOpenWebUiKnowledgeIngestFn(
  options: CreateOpenWebUiKnowledgeIngestOptions,
): OpenWebUiKnowledgeIngestFn {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  let root: string | null = null;
  let rootError: string | null = null;
  try {
    root = fs.realpathSync(path.resolve(options.sourceRoot,),);
  } catch {
    rootError = "source_root_unavailable";
  }

  const ingestOptions: IngestOptions = {};
  if (options.model !== undefined) { ingestOptions.model = options.model; }
  if (options.maxChunkChars !== undefined) { ingestOptions.maxChunkChars = options.maxChunkChars; }
  if (options.overlapChars !== undefined) { ingestOptions.overlapChars = options.overlapChars; }

  async function ingestRecord(record: OpenWebUiKnowledgeSourceRecord,): Promise<OpenWebUiKnowledgeIngestResult> {
    if (!root) { return { status: "failed", reason: rootError ?? "source_root_unavailable", }; }

    const rawPath = textValue(record.resolvedPath,) ?? textValue(record.sourceResolvedPath,);
    if (!rawPath) { return { status: "failed", reason: "missing_resolved_path", }; }

    const sourceId = textValue(record.sourceFileId,) ?? textValue(record.sourceId,);
    if (!sourceId) { return { status: "failed", reason: "missing_source_id", }; }

    const candidate = path.isAbsolute(rawPath,) ? rawPath : path.resolve(root, rawPath,);
    let realPath: string;
    try {
      realPath = fs.realpathSync(candidate,);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return { status: "failed", reason: code === "ENOENT" ? "file_not_found" : "path_unresolved", };
    }

    const relFromRoot = path.relative(root, realPath,);
    const withinRoot = relFromRoot !== "" && relFromRoot !== ".." &&
      !relFromRoot.startsWith(`..${path.sep}`,) && !path.isAbsolute(relFromRoot,);

    if (!withinRoot) { return { status: "skipped", reason: "path_outside_source_root", }; }

    if (!isAllowedTextType(realPath, textValue(record.mimeType,),)) {
      return { status: "skipped", reason: "unsupported_file_type", };
    }

    let stats: fs.Stats;
    try {
      stats = fs.statSync(realPath,);
    } catch {
      return { status: "failed", reason: "file_not_found", };
    }

    if (!stats.isFile()) { return { status: "skipped", reason: "not_regular_file", }; }
    if (stats.size > maxBytes) { return { status: "skipped", reason: "file_too_large", }; }

    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(realPath,);
    } catch {
      return { status: "failed", reason: "read_failed", };
    }

    if (bytes.byteLength > maxBytes) { return { status: "skipped", reason: "file_too_large", }; }
    if (bytes.includes(0,)) { return { status: "skipped", reason: "binary_content", }; }

    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true, },).decode(bytes,);
    } catch {
      return { status: "skipped", reason: "binary_content", };
    }

    if (text.trim() === "") { return { status: "skipped", reason: "empty_text", }; }

    const relativePath = path.relative(root, realPath,).split(path.sep,).join("/",);
    const knowledgeIds = Array.isArray(record.linkedKnowledgeIds,)
      ? record.linkedKnowledgeIds.filter((id,): id is string => typeof id === "string" && id.trim() !== "")
      : [];

    const primaryKnowledgeId = textValue(record.sourceKnowledgeId,);
    if (knowledgeIds.length === 0 && primaryKnowledgeId) { knowledgeIds.push(primaryKnowledgeId,); }

    const title = textValue(record.sourceKnowledgeName,) ?? textValue(record.title,) ??
      textValue(record.filename,) ?? textValue(record.fileRef,) ?? sourceId;

    const input: RagDocumentInput = {
      sourceKind: "openwebui_knowledge",
      sourceId,
      title,
      sourceUri: relativePath,
      text,
      meta: {
        knowledgeId: primaryKnowledgeId,
        knowledgeIds,
        sourceTable: textValue(record.sourceTable,) ?? textValue(record.kind,) ?? "knowledge_file",
        contentHash: hashText(text,),
        sourceHash: textValue(record.sha256,) ?? textValue(record.hash,),
        relativePath,
        sourceFileId: textValue(record.sourceFileId,),
        openwebuiSourceId: textValue(record.sourceId,),
        filename: textValue(record.filename,),
        sourceUserId: textValue(record.sourceUserId,),
      },
    };

    const scope = typeof options.scope === "function" ? options.scope(record,) : options.scope;
    if (scope !== undefined) { input.scope = scope; }

    if (typeof record.mimeType === "string" && record.mimeType.trim() !== "") {
      input.mimeType = record.mimeType.trim();
    }

    const result = await ingestRagDocument(options.db, options.embed ?? embedText, input, ingestOptions,);
    if (result.status === "failed") {
      return { status: "failed", reason: result.reason ?? "ingest_failed", };
    }

    return {
      status: "ingested",
      chunks: result.chunks,
      embeddingIds: result.embeddingIds,
    };
  }

  return async (record,) => {
    try {
      return await ingestRecord(record,);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error,);
      const safeMessage = root ? message.split(root,).join("<sourceRoot>",) : message;
      return { status: "failed", reason: `unexpected_error: ${safeMessage}`, };
    }
  };
}

/** Options for {@link reembedOpenWebUiKnowledgeIntoRag}. */
export interface ReembedOpenWebUiKnowledgeIntoRagOptions
  extends Omit<CreateOpenWebUiKnowledgeIngestOptions, "sourceRoot">
{
  /** Explicit opt-in. Must be true to ingest; otherwise a no-op plan (existing enable flag). */
  optIn?: boolean;
  /** Restrict to one OpenWebUI user id (best-effort, when column exists). */
  userId?: string;
  /** Home path to redact from warning strings. Pass null to disable. */
  homePath?: string | null;
}

/**
 * Production caller: run the OpenWebUI knowledge re-embed against an open
 * source DB and ingest each record text into the loop-lore RAG store via
 * {@link createOpenWebUiKnowledgeIngestFn}. Source vectors are never
 * imported (text only, rebuilt embeddings); without optIn no source file
 * is read and no ingest happens. Per-record failures degrade to failed
 * counts + warnings inside the re-embed loop, never a batch abort.
 * Caller owns the source DB/snapshot lifecycle.
 * @param sourceDb - read-only OpenWebUI source database
 * @param sourceRoot - OpenWebUI source root confining record paths
 * @param options - RAG store, embedder, scope resolver and opt-in knobs
 * @returns the re-embed plan with per-record ingest outcomes
 */
export async function reembedOpenWebUiKnowledgeIntoRag(
  sourceDb: Database,
  sourceRoot: string,
  options: ReembedOpenWebUiKnowledgeIntoRagOptions,
): Promise<OpenWebUiKnowledgeReembedPlan> {
  const hasScope = (scope: RagScope | undefined,): boolean =>
    scope !== undefined && (scope.userId !== undefined || scope.worldId !== undefined || scope.chatId !== undefined);

  // Refuse unscoped ingest: all-NULL-scope documents match any retrieval
  // (RD-3a), so a caller scope is mandatory here. No production caller
  // exists yet; the low-level create fn keeps its unscoped behaviour.
  if (options.scope === undefined || (typeof options.scope !== "function" && !hasScope(options.scope,))) {
    throw new Error(
      "reembedOpenWebUiKnowledgeIntoRag requires a caller scope: unscoped documents match any retrieval (RD-3a)",
    );
  }

  const ingestRecord = createOpenWebUiKnowledgeIngestFn({
    db: options.db,
    sourceRoot,
    ...(options.embed !== undefined ? { embed: options.embed, } : {}),
    ...(options.scope !== undefined ? { scope: options.scope, } : {}),
    ...(options.model !== undefined ? { model: options.model, } : {}),
    ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes, } : {}),
    ...(options.maxChunkChars !== undefined ? { maxChunkChars: options.maxChunkChars, } : {}),
    ...(options.overlapChars !== undefined ? { overlapChars: options.overlapChars, } : {}),
  },);

  return reembedOpenWebUiKnowledgeFromDb(sourceDb, sourceRoot, {
    ...(options.optIn !== undefined ? { optIn: options.optIn, } : {}),
    ...(options.userId !== undefined ? { userId: options.userId, } : {}),
    ...(options.homePath !== undefined ? { homePath: options.homePath, } : {}),
    ingest: async (record,) => {
      const resolvedScope = typeof options.scope === "function" ? options.scope(record,) : options.scope;
      if (!hasScope(resolvedScope,)) {
        return { status: "failed", error: "unscoped_record: scope resolver returned no scope", };
      }

      const result = await ingestRecord(record,);
      return {
        status: result.status,
        ...(result.reason !== undefined ? { error: result.reason, } : {}),
      };
    },
  },);
}

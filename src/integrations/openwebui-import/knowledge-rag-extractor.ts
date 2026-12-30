// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 780
// Cohesive knowledge-RAG extractor: source inventory, vector-collection classification and warnings share one extraction pass.

import { Database, } from "bun:sqlite";
import fs from "node:fs";
import path from "node:path";
import {
  defaultRedactHomePath,
  redactHomePath,
  resolvePathWithinRoot,
  resolveSourceRoot,
} from "./redaction";
import { openReadOnlySqlite, readOpenWebUiSource, } from "./source-reader";
import type { OpenWebUiSourceManifest, ReadOpenWebUiSourceOptions, } from "./types";
import { asTrimmedString, } from "./value-helpers";


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 780
// Cohesive knowledge-RAG extractor: source inventory, vector-collection classification and warnings share one extraction pass.


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 780
// Cohesive knowledge-RAG extractor: source inventory, vector-collection classification and warnings share one extraction pass.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 780
// Cohesive knowledge-RAG extractor: source inventory, vector-collection classification and warnings share one extraction pass.

import { parseJsonColumn, } from "./json-column";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 780
// Cohesive knowledge-RAG extractor: source inventory, vector-collection classification and warnings share one extraction pass.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 780
// Cohesive knowledge-RAG extractor: source inventory, vector-collection classification and warnings share one extraction pass.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 780
// Cohesive knowledge-RAG extractor: source inventory, vector-collection classification and warnings share one extraction pass.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 780
// Cohesive knowledge-RAG extractor: source inventory, vector-collection classification and warnings share one extraction pass.

import { isRecord, } from "../../utils";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 780
// Cohesive knowledge-RAG extractor: source inventory, vector-collection classification and warnings share one extraction pass.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 780
// Cohesive knowledge-RAG extractor: source inventory, vector-collection classification and warnings share one extraction pass.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 780
// Cohesive knowledge-RAG extractor: source inventory, vector-collection classification and warnings share one extraction pass.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 780
// Cohesive knowledge-RAG extractor: source inventory, vector-collection classification and warnings share one extraction pass.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 780
// Cohesive knowledge-RAG extractor: source inventory, vector-collection classification and warnings share one extraction pass.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 780
// Cohesive knowledge-RAG extractor: source inventory, vector-collection classification and warnings share one extraction pass.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 780
// Cohesive knowledge-RAG extractor: source inventory, vector-collection classification and warnings share one extraction pass.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 780
// Cohesive knowledge-RAG extractor: source inventory, vector-collection classification and warnings share one extraction pass.

const SOURCE = "openwebui" as const;

export const KNOWLEDGE_RAG_REBUILD_WARNING =
  "OpenWebUI vector/embedding data is not portable: never import embeddings/HNSW; rebuild knowledge from source files/text with loop-lore's configured embedding model.";
export const KNOWLEDGE_WEB_SEARCH_CACHE_WARNING =
  "OpenWebUI web-search vector collections are ephemeral cache; skip import and do not re-embed.";
export const KNOWLEDGE_USER_MEMORY_SIGNAL_WARNING =
  "OpenWebUI user-memory vector collection is an existence signal only; do not import memory vectors as a data source.";
export const KNOWLEDGE_NO_EMBEDDING_RUN_WARNING =
  "No embeddings were generated and no automatic ingest was started by this inventory.";

export type OpenWebUiVectorCollectionClass =
  | "web_search_cache"
  | "user_memory"
  | "knowledge_or_other";

export type OpenWebUiVectorCollectionAction =
  | "skip_cache"
  | "existence_signal_only"
  | "rebuild_not_import";

export interface OpenWebUiVectorCollectionInventoryItem {
  name: string;
  /** Chroma collection id when available from chroma.sqlite3 metadata. */
  collectionId: string | null;
  class: OpenWebUiVectorCollectionClass;
  action: OpenWebUiVectorCollectionAction;
  /** Always false — vectors/embeddings are never imported from OpenWebUI. */
  vectorsImportable: false;
  /** Dimension from collection metadata when available (informational only). */
  dimension: number | null;
  /** HNSW distance space when available (informational only). */
  distanceSpace: string | null;
  /** Human note for reports. */
  note: string;
}

export type OpenWebUiKnowledgeSourceKind =
  | "knowledge"
  | "knowledge_file"
  | "knowledge_directory"
  | "document"
  | "file_link";

export interface OpenWebUiKnowledgeSourceRecord {
  kind: OpenWebUiKnowledgeSourceKind;
  source: "openwebui";
  sourceTable: string;
  sourceId: string;
  /** Knowledge/file display name/title when available. */
  title: string | null;
  /** Source filename/path reference when available (home-redacted, basename-safe). */
  fileRef: string | null;
  /** Content/file hash when available (metadata only; no binary read). */
  hash: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  /** Linked knowledge/source ids when available (string values only). */
  linkedIds: Record<string, string>;
  /** Re-embed is required; this record is a manifest input, not an embedding. */
  rebuildAction: "reembed_source";
  /** Never true. */
  embeddingImported: false;
}

export interface OpenWebUiKnowledgeRagExtraction {
  knowledge: OpenWebUiKnowledgeSourceRecord[];
  knowledgeFiles: OpenWebUiKnowledgeSourceRecord[];
  knowledgeDirectories: OpenWebUiKnowledgeSourceRecord[];
  documents: OpenWebUiKnowledgeSourceRecord[];
  /** File rows relevant to knowledge/RAG (linked by knowledge/file records) or present as source refs. */
  fileLinks: OpenWebUiKnowledgeSourceRecord[];
  /** Flat deterministic list of rebuildable source records (all groups). */
  rebuildManifest: OpenWebUiKnowledgeSourceRecord[];
  vectorCollections: OpenWebUiVectorCollectionInventoryItem[];
  vectorDbPresent: boolean;
  /** True when chroma.sqlite3 metadata was inspected (metadata tables only). */
  vectorMetadataRead: boolean;
  /** HNSW/binary segment files are never read as embeddings. */
  hnswBinaryRead: false;
  warnings: string[];
  counts: Record<string, number>;
}

export interface ReadOpenWebUiKnowledgeRagResult extends OpenWebUiKnowledgeRagExtraction {
  manifest: OpenWebUiSourceManifest;
  sourceRoot: string;
  snapshotPath: string;
  cleanup: () => void;
}

export interface ExtractOpenWebUiKnowledgeRagOptions {
  /** Real OpenWebUI source root (for vector_db inventory). */
  sourceRoot: string;
  /** Home path to redact from emitted strings. Default: `process.env.HOME`. Pass `null` to disable. */
  homePath?: string | null;
}
function normalizeSize(value: unknown,): number | null {
  if (typeof value === "number" && Number.isFinite(value,) && value >= 0) {
    return Math.trunc(value,);
  }

  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value,);
    if (Number.isFinite(n,) && n >= 0) { return Math.trunc(n,); }
  }

  return null;
}
function redactStr(value: unknown, homePath: string | null | undefined,): string | null {
  const s = asTrimmedString(value,);
  if (s === null) { return null; }
  return redactHomePath(s, homePath,);
}

function redactPathRef(value: unknown, homePath: string | null | undefined,): string | null {
  const s = asTrimmedString(value,);
  if (s === null) { return null; }
  const redacted = redactHomePath(s, homePath,);
  // Keep only a safe basename-style ref when it still looks like an absolute local path.
  if (redacted.startsWith("/",) || /^[A-Za-z]:[\\/]/.test(redacted,)) {
    const base = path.posix.basename(redacted.replace(/\\/g, "/",),);
    return base || null;
  }

  return redacted;
}

function pickFirstString(record: Record<string, unknown>, keys: readonly string[],): string | null {
  for (const key of keys) {
    const v = asTrimmedString(record[key],);
    if (v !== null) { return v; }
  }

  return null;
}

function pickFirstNumber(record: Record<string, unknown>, keys: readonly string[],): number | null {
  for (const key of keys) {
    const v = normalizeSize(record[key],);
    if (v !== null) { return v; }
  }

  return null;
}

function recordId(record: Record<string, unknown>, table: string, index: number,): string {
  const candidates = ["id", "uuid", "file_id", "knowledge_id", "document_id", "collection_name",];
  for (const key of candidates) {
    const v = record[key];
    if (typeof v === "string" && v.trim() !== "") { return v.trim(); }
    if (typeof v === "number" && Number.isFinite(v,)) { return String(Math.trunc(v,),); }
  }

  return `${table}:${index + 1}`;
}

function linkedIdsFromRecord(record: Record<string, unknown>, keys: readonly string[],): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const v = record[key];
    if (typeof v === "string" && v.trim() !== "") { out[key] = v.trim(); }
    else if (typeof v === "number" && Number.isFinite(v,)) { out[key] = String(Math.trunc(v,),); }
  }

  return out;
}

function sortLinkedIds(value: Record<string, string>,): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(value,).sort((a, b,) => a.localeCompare(b,))) {
    out[key] = value[key] ?? "";
  }

  return out;
}

function sortRecords(items: OpenWebUiKnowledgeSourceRecord[],): OpenWebUiKnowledgeSourceRecord[] {
  return items.slice().sort((a, b,) => {
    const byKind = a.kind.localeCompare(b.kind,);
    if (byKind !== 0) { return byKind; }
    const byTable = a.sourceTable.localeCompare(b.sourceTable,);
    if (byTable !== 0) { return byTable; }
    const byId = a.sourceId.localeCompare(b.sourceId,);
    if (byId !== 0) { return byId; }
    return (a.title ?? "").localeCompare(b.title ?? "",);
  },);
}

function buildSelectAll(table: string, cols: Set<string>, wanted: readonly string[],): string {
  const selected = wanted.filter((c,) => cols.has(c.toLowerCase(),));
  const parts = selected.length > 0
    ? selected.map((c,) => `"${c.replace(/"/g, '""',)}"`)
    : ["rowid AS rowid",];

  return `SELECT ${parts.join(", ",)} FROM "${table.replace(/"/g, '""',)}" ORDER BY rowid ASC`;
}

function readGenericRows(
  db: Database,
  table: string,
  wanted: readonly string[],
): { rows: Record<string, unknown>[]; warnings: string[] } {
  if (!tableExists(db, table,)) { return { rows: [], warnings: [], }; }
  const cols = tableColumns(db, table,);
  const sql = buildSelectAll(table, cols, wanted,);
  try {
    return { rows: db.query<Record<string, unknown>, []>(sql,).all(), warnings: [], };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err,);
    return {
      rows: [],
      warnings: [
        `Skipped table "${table}" read after metadata-only select failed (no widened SELECT * fallback): ${msg}`,
      ],
    };
  }
}

function maybeJsonObject(value: unknown,): Record<string, unknown> | null {
  const parsed = typeof value === "string" ? parseJsonColumn(value,) : value;
  return isRecord(parsed,) ? parsed : null;
}

function extractKnowledgeRecords(
  db: Database,
  homePath: string | null | undefined,
): { records: OpenWebUiKnowledgeSourceRecord[]; count: number; warnings: string[] } {
  const warnings: string[] = [];
  const read = readGenericRows(db, "knowledge", [
    "id",
    "user_id",
    "name",
    "meta",
    "hash",
    "mime_type",
    "size",
    "file_size",
    "collection_name",
  ],);

  warnings.push(...read.warnings,);
  const records = read.rows.map((row, index,): OpenWebUiKnowledgeSourceRecord => {
    const meta = maybeJsonObject(row.meta,);
    const title = redactStr(
      pickFirstString(row, ["name", "title",],) ?? (meta ? pickFirstString(meta, ["name", "title",],) : null),
      homePath,
    );

    const fileRef = redactPathRef(
      meta ? pickFirstString(meta, ["source", "file", "path",],) : null,
      homePath,
    );

    const hash = asTrimmedString(row.hash,) ?? (meta ? asTrimmedString(meta.hash,) : null);
    return {
      kind: "knowledge",
      source: SOURCE,
      sourceTable: "knowledge",
      sourceId: recordId(row, "knowledge", index,),
      title,
      fileRef,
      hash,
      mimeType: asTrimmedString(row.mime_type,) ?? (meta ? asTrimmedString(meta.mime_type,) : null),
      sizeBytes: pickFirstNumber(row, ["size", "file_size",],) ??
        (meta ? pickFirstNumber(meta, ["size", "file_size",],) : null),
      linkedIds: sortLinkedIds(linkedIdsFromRecord(row, ["id", "user_id", "collection_name",],),),
      rebuildAction: "reembed_source",
      embeddingImported: false,
    };
  },);

  if (tableExists(db, "knowledge",) && read.rows.length === 0 && read.warnings.length === 0) {
    warnings.push("knowledge table present but empty (0 rows)",);
  }

  return { records: sortRecords(records,), count: read.rows.length, warnings, };
}

function extractKnowledgeFileRecords(
  db: Database,
  homePath: string | null | undefined,
): { records: OpenWebUiKnowledgeSourceRecord[]; count: number; warnings: string[] } {
  const warnings: string[] = [];
  const read = readGenericRows(db, "knowledge_file", [
    "id",
    "knowledge_id",
    "file_id",
    "user_id",
    "meta",
    "hash",
    "name",
    "title",
    "filename",
    "path",
    "file_path",
    "mime_type",
    "size",
    "file_size",
  ],);

  warnings.push(...read.warnings,);
  const records = read.rows.map((row, index,): OpenWebUiKnowledgeSourceRecord => {
    const meta = maybeJsonObject(row.meta,);
    const title = redactStr(
      pickFirstString(row, ["name", "title", "filename",],) ??
        (meta ? pickFirstString(meta, ["name", "title", "filename",],) : null),
      homePath,
    );

    const fileRef = redactPathRef(
      pickFirstString(row, ["path", "file_path", "filename",],) ??
        (meta ? pickFirstString(meta, ["path", "file_path", "source",],) : null),
      homePath,
    );

    return {
      kind: "knowledge_file",
      source: SOURCE,
      sourceTable: "knowledge_file",
      sourceId: recordId(row, "knowledge_file", index,),
      title,
      fileRef,
      hash: asTrimmedString(row.hash,) ?? (meta ? asTrimmedString(meta.hash,) : null),
      mimeType: asTrimmedString(row.mime_type,) ?? (meta ? asTrimmedString(meta.content_type,) : null),
      sizeBytes: pickFirstNumber(row, ["size", "file_size",],) ??
        (meta ? pickFirstNumber(meta, ["size",],) : null),
      linkedIds: sortLinkedIds(linkedIdsFromRecord(row, ["id", "knowledge_id", "file_id", "user_id",],),),
      rebuildAction: "reembed_source",
      embeddingImported: false,
    };
  },);

  if (tableExists(db, "knowledge_file",) && read.rows.length === 0 && read.warnings.length === 0) {
    warnings.push("knowledge_file table present but empty (0 rows)",);
  }

  return { records: sortRecords(records,), count: read.rows.length, warnings, };
}

function extractKnowledgeDirectoryRecords(
  db: Database,
  homePath: string | null | undefined,
): { records: OpenWebUiKnowledgeSourceRecord[]; count: number; warnings: string[] } {
  const warnings: string[] = [];
  const read = readGenericRows(db, "knowledge_directory", [
    "id",
    "knowledge_id",
    "parent_id",
    "name",
    "path",
    "user_id",
    "meta",
    "hash",
  ],);

  warnings.push(...read.warnings,);
  const records = read.rows.map((row, index,): OpenWebUiKnowledgeSourceRecord => {
    const meta = maybeJsonObject(row.meta,);
    return {
      kind: "knowledge_directory",
      source: SOURCE,
      sourceTable: "knowledge_directory",
      sourceId: recordId(row, "knowledge_directory", index,),
      title: redactStr(pickFirstString(row, ["name", "title",],), homePath,),
      fileRef: redactPathRef(pickFirstString(row, ["path",],), homePath,),
      hash: asTrimmedString(row.hash,) ?? (meta ? asTrimmedString(meta.hash,) : null),
      mimeType: null,
      sizeBytes: null,
      linkedIds: sortLinkedIds(linkedIdsFromRecord(row, ["id", "knowledge_id", "parent_id", "user_id",],),),
      rebuildAction: "reembed_source",
      embeddingImported: false,
    };
  },);

  if (tableExists(db, "knowledge_directory",) && read.rows.length === 0 && read.warnings.length === 0) {
    warnings.push("knowledge_directory table present but empty (0 rows)",);
  }

  return { records: sortRecords(records,), count: read.rows.length, warnings, };
}

function extractDocumentRecords(
  db: Database,
  homePath: string | null | undefined,
): { records: OpenWebUiKnowledgeSourceRecord[]; count: number; warnings: string[] } {
  const warnings: string[] = [];
  const read = readGenericRows(db, "document", [
    "id",
    "collection_name",
    "name",
    "title",
    "filename",
    "user_id",
    "meta",
    "hash",
    "mime_type",
    "size",
    "file_size",
    "file_name",
    "path",
  ],);

  warnings.push(...read.warnings,);
  const records = read.rows.map((row, index,): OpenWebUiKnowledgeSourceRecord => {
    const meta = maybeJsonObject(row.meta,);
    const title = redactStr(
      pickFirstString(row, ["title", "name", "filename",],) ??
        (meta ? pickFirstString(meta, ["title", "name", "filename",],) : null),
      homePath,
    );

    const fileRef = redactPathRef(
      pickFirstString(row, ["filename", "file_name", "path",],) ??
        (meta ? pickFirstString(meta, ["source", "file_id", "path", "name",],) : null),
      homePath,
    );

    return {
      kind: "document",
      source: SOURCE,
      sourceTable: "document",
      sourceId: recordId(row, "document", index,),
      title,
      fileRef,
      hash: asTrimmedString(row.hash,) ?? (meta ? asTrimmedString(meta.hash,) : null),
      mimeType: asTrimmedString(row.mime_type,) ?? (meta ? asTrimmedString(meta.content_type,) : null),
      sizeBytes: pickFirstNumber(row, ["size", "file_size",],) ?? (meta ? pickFirstNumber(meta, ["size",],) : null),
      linkedIds: sortLinkedIds(linkedIdsFromRecord(row, ["id", "collection_name", "user_id",],),),
      rebuildAction: "reembed_source",
      embeddingImported: false,
    };
  },);

  if (tableExists(db, "document",) && read.rows.length === 0 && read.warnings.length === 0) {
    warnings.push("document table present but empty (0 rows)",);
  }

  return { records: sortRecords(records,), count: read.rows.length, warnings, };
}

function extractFileLinkRecords(
  db: Database,
  homePath: string | null | undefined,
  linkedFileIds: ReadonlySet<string>,
): { records: OpenWebUiKnowledgeSourceRecord[]; count: number; warnings: string[] } {
  const warnings: string[] = [];
  if (!tableExists(db, "file",)) {
    return { records: [], count: 0, warnings, };
  }

  const read = readGenericRows(db, "file", [
    "id",
    "user_id",
    "filename",
    "meta",
    "hash",
    "path",
    "mime_type",
    "size",
    "file_size",
    "name",
  ],);

  warnings.push(...read.warnings,);
  const relevant = read.rows
    .map((row, index,) => ({ row, index, id: recordId(row, "file", index,), }))
    .filter((entry,) => linkedFileIds.size > 0 && linkedFileIds.has(entry.id,));

  const records = relevant.map(({ row, index, },): OpenWebUiKnowledgeSourceRecord => {
    const meta = maybeJsonObject(row.meta,);
    const title = redactStr(
      pickFirstString(row, ["filename", "name",],) ?? (meta ? pickFirstString(meta, ["name", "filename",],) : null),
      homePath,
    );

    const mimeType = asTrimmedString(row.mime_type,) ??
      (meta ? asTrimmedString(meta.content_type,) ?? asTrimmedString(meta.mime_type,) : null);

    const sizeBytes = pickFirstNumber(row, ["size", "file_size",],) ??
      (meta ? pickFirstNumber(meta, ["size", "file_size",],) : null);

    return {
      kind: "file_link",
      source: SOURCE,
      sourceTable: "file",
      sourceId: recordId(row, "file", index,),
      title,
      fileRef: redactPathRef(pickFirstString(row, ["path", "filename",],), homePath,),
      hash: asTrimmedString(row.hash,) ?? (meta ? asTrimmedString(meta.hash,) : null),
      mimeType,
      sizeBytes,
      linkedIds: sortLinkedIds(linkedIdsFromRecord(row, ["id", "user_id",],),),
      rebuildAction: "reembed_source",
      embeddingImported: false,
    };
  },);

  // Report the total file table count for visibility (metadata only), but only
  // emit file_link manifest records for knowledge-relevant links.
  const count = read.rows.length;
  if (count > 0 && linkedFileIds.size === 0 && read.warnings.length === 0) {
    warnings.push(
      `file table has ${count} row(s) but no knowledge/document file links were found; no knowledge file-link manifest records emitted`,
    );
  }

  return { records: sortRecords(records,), count, warnings, };
}

function classifyVectorCollection(name: string,): {
  class: OpenWebUiVectorCollectionClass;
  action: OpenWebUiVectorCollectionAction;
  note: string;
} {
  if (name.startsWith("web-search-",)) {
    return {
      class: "web_search_cache",
      action: "skip_cache",
      note: "Ephemeral web-search cache. Skip import; do not re-embed; vectors not portable.",
    };
  }

  if (name.startsWith("user-memory-",) || name === "user-memory") {
    return {
      class: "user_memory",
      action: "existence_signal_only",
      note:
        "User-memory vector existence signal only. Do not import vectors or treat as a data source; rebuild not import.",
    };
  }

  return {
    class: "knowledge_or_other",
    action: "rebuild_not_import",
    note: "Unknown/knowledge collection. Do not import vectors; rebuild embeddings from source files/text if needed.",
  };
}

interface ChromaCollectionRow {
  id: unknown;
  name: unknown;
  dimension: unknown;
}

function readChromaCollections(chromaDbPath: string,): {
  items: OpenWebUiVectorCollectionInventoryItem[];
  warnings: string[];
} {
  const warnings: string[] = [];
  const db = openReadOnlySqlite(chromaDbPath,);
  try {
    const hasCollections = tableExists(db, "collections",);
    if (!hasCollections) {
      warnings.push("vector_db/chroma.sqlite3 has no collections table; cannot inventory collection names",);
      return { items: [], warnings, };
    }

    const rows = db.query<ChromaCollectionRow, []>(
      "SELECT id, name, dimension FROM collections ORDER BY name ASC, id ASC",
    ).all();

    const spaceByCollection = new Map<string, string>();
    if (tableExists(db, "collection_metadata",)) {
      try {
        const metaRows = db.query<{ collection_id: unknown; key: unknown; string_value: unknown }, []>(
          "SELECT collection_id, key, string_value FROM collection_metadata WHERE key = 'hnsw:space' ORDER BY collection_id ASC",
        ).all();

        for (const row of metaRows) {
          const cid = asTrimmedString(row.collection_id,) ??
            (typeof row.collection_id === "number" ? String(row.collection_id,) : null);

          const val = asTrimmedString(row.string_value,);
          if (cid && val) { spaceByCollection.set(cid, val,); }
        }
      } catch {
        warnings.push(
          "Could not read chroma collection_metadata (metadata only); continuing without distance-space labels",
        );
      }
    }

    const items = rows.map((row,): OpenWebUiVectorCollectionInventoryItem => {
      const name = asTrimmedString(row.name,) ?? `unknown-collection-${String(row.id ?? "",)}`;
      const collectionId = asTrimmedString(row.id,) ??
        (typeof row.id === "number" ? String(row.id,) : null);

      const classified = classifyVectorCollection(name,);
      return {
        name,
        collectionId,
        class: classified.class,
        action: classified.action,
        vectorsImportable: false,
        dimension: normalizeSize(row.dimension,),
        distanceSpace: collectionId ? (spaceByCollection.get(collectionId,) ?? null) : null,
        note: classified.note,
      };
    },);

    // No embeddings/HNSW binary reads: do not query embeddings, embedding_metadata blobs, or segment *.bin files.

    return {
      items: items.sort((a, b,) => {
        const byName = a.name.localeCompare(b.name,);
        if (byName !== 0) { return byName; }
        return (a.collectionId ?? "").localeCompare(b.collectionId ?? "",);
      },),
      warnings,
    };
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

function inventoryVectorDb(
  sourceRoot: string,
): {
  vectorCollections: OpenWebUiVectorCollectionInventoryItem[];
  vectorDbPresent: boolean;
  vectorMetadataRead: boolean;
  warnings: string[];
} {
  const warnings: string[] = [];
  const root = resolveSourceRoot(sourceRoot,);
  const vectorDbDir = path.join(root, "vector_db",);

  let dirExists = false;
  try {
    dirExists = fs.statSync(vectorDbDir,).isDirectory();
  } catch {
    dirExists = false;
  }

  if (!dirExists) {
    return {
      vectorCollections: [],
      vectorDbPresent: false,
      vectorMetadataRead: false,
      warnings: ["vector_db/ directory not found (no vector collections to inventory)",],
    };
  }

  // Only inspect directory entries and chroma.sqlite3 metadata. Never read *.bin segment files.
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(vectorDbDir,).sort((a, b,) => a.localeCompare(b,));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err,);
    warnings.push(`Failed to list vector_db/: ${msg}`,);
  }

  const chromaName = "chroma.sqlite3";
  const chromaPath = path.join(vectorDbDir, chromaName,);
  const hasChroma = entries.includes(chromaName,) && fs.existsSync(chromaPath,);

  // Presence signal only (names, no binary reads).
  const segmentDirNames = entries.filter((name,) => {
    if (name === chromaName || name === ".DS_Store") { return false; }
    try {
      return fs.statSync(path.join(vectorDbDir, name,),).isDirectory();
    } catch {
      return false;
    }
  },);

  if (segmentDirNames.length > 0) {
    warnings.push(
      `vector_db contains ${segmentDirNames.length} segment director${
        segmentDirNames.length === 1 ? "y" : "ies"
      } (HNSW binaries not read/imported)`,
    );
  }

  if (!hasChroma) {
    warnings.push(
      "vector_db/ present but chroma.sqlite3 metadata DB not found; collection names unavailable",
    );

    return {
      vectorCollections: [],
      vectorDbPresent: true,
      vectorMetadataRead: false,
      warnings,
    };
  }

  // Confine read to source root.
  try {
    const safeChromaPath = resolvePathWithinRoot(root, path.join("vector_db", chromaName,),);
    const chroma = readChromaCollections(safeChromaPath,);
    warnings.push(...chroma.warnings,);

    return {
      vectorCollections: chroma.items,
      vectorDbPresent: true,
      vectorMetadataRead: true,
      warnings,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err,);
    warnings.push(
      `Failed to read vector_db chroma metadata (metadata only); continuing without collection inventory: ${msg}`,
    );

    return {
      vectorCollections: [],
      vectorDbPresent: true,
      vectorMetadataRead: false,
      warnings,
    };
  }
}

/**
 * Extract a read-only knowledge/RAG inventory and rebuild manifest from an
 * OpenWebUI snapshot DB plus source root.
 *
 * Never reads HNSW binary segments, never imports embeddings/vectors, never
 * starts embedding/ingest jobs.
 */
export function extractOpenWebUiKnowledgeRagFromDb(
  db: Database,
  opts: ExtractOpenWebUiKnowledgeRagOptions,
): OpenWebUiKnowledgeRagExtraction {
  const homePath = opts.homePath === undefined ? defaultRedactHomePath() : opts.homePath;
  const warnings: string[] = [
    KNOWLEDGE_RAG_REBUILD_WARNING,
    KNOWLEDGE_NO_EMBEDDING_RUN_WARNING,
  ];

  const knowledge = extractKnowledgeRecords(db, homePath,);
  const knowledgeFiles = extractKnowledgeFileRecords(db, homePath,);
  const knowledgeDirectories = extractKnowledgeDirectoryRecords(db, homePath,);
  const documents = extractDocumentRecords(db, homePath,);

  const linkedFileIds = new Set<string>();
  for (const rec of knowledgeFiles.records) {
    const fid = rec.linkedIds.file_id;
    if (fid) { linkedFileIds.add(fid,); }
  }

  for (const rec of documents.records) {
    const fid = rec.linkedIds.file_id;
    if (fid) { linkedFileIds.add(fid,); }
  }

  const fileLinks = extractFileLinkRecords(db, homePath, linkedFileIds,);

  warnings.push(
    ...knowledge.warnings,
    ...knowledgeFiles.warnings,
    ...knowledgeDirectories.warnings,
    ...documents.warnings,
    ...fileLinks.warnings,
  );

  const vectorInventory = inventoryVectorDb(opts.sourceRoot,);
  warnings.push(...vectorInventory.warnings,);

  if (vectorInventory.vectorCollections.some((c,) => c.class === "web_search_cache")) {
    warnings.push(KNOWLEDGE_WEB_SEARCH_CACHE_WARNING,);
  }

  if (vectorInventory.vectorCollections.some((c,) => c.class === "user_memory")) {
    warnings.push(KNOWLEDGE_USER_MEMORY_SIGNAL_WARNING,);
  }

  const rebuildManifest = sortRecords([
    ...knowledge.records,
    ...knowledgeFiles.records,
    ...knowledgeDirectories.records,
    ...documents.records,
    ...fileLinks.records,
  ],);

  const counts: Record<string, number> = {
    knowledge_rows: knowledge.count,
    knowledge_file_rows: knowledgeFiles.count,
    knowledge_directory_rows: knowledgeDirectories.count,
    document_rows: documents.count,
    file_rows: fileLinks.count,
    knowledge_relevant_file_links: fileLinks.records.length,
    rebuild_manifest_records: rebuildManifest.length,
    vector_collections: vectorInventory.vectorCollections.length,
    vector_collections_web_search_cache: vectorInventory.vectorCollections
      .filter((c,) => c.class === "web_search_cache").length,
    vector_collections_user_memory_signal: vectorInventory.vectorCollections
      .filter((c,) => c.class === "user_memory").length,
    vector_collections_knowledge_or_other: vectorInventory.vectorCollections
      .filter((c,) => c.class === "knowledge_or_other").length,
  };

  const uniqWarnings = [...new Set(warnings.filter((w,) => w.trim() !== ""),),];

  return {
    knowledge: knowledge.records,
    knowledgeFiles: knowledgeFiles.records,
    knowledgeDirectories: knowledgeDirectories.records,
    documents: documents.records,
    fileLinks: fileLinks.records,
    rebuildManifest,
    vectorCollections: vectorInventory.vectorCollections,
    vectorDbPresent: vectorInventory.vectorDbPresent,
    vectorMetadataRead: vectorInventory.vectorMetadataRead,
    hnswBinaryRead: false,
    warnings: uniqWarnings,
    counts,
  };
}

/**
 * Convenience: open snapshot DB read-only and extract knowledge/RAG inventory.
 */
export function extractOpenWebUiKnowledgeRagFromSnapshot(
  snapshotPath: string,
  opts: ExtractOpenWebUiKnowledgeRagOptions,
): OpenWebUiKnowledgeRagExtraction {
  const db = openReadOnlySqlite(snapshotPath,);
  try {
    return extractOpenWebUiKnowledgeRagFromDb(db, opts,);
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

/**
 * Read an OpenWebUI source and emit a knowledge/RAG rebuild inventory.
 * Read-only: snapshots DB, inspects metadata, never imports vectors/embeddings.
 * @throws {unknown} Re-throws source read or extraction errors after cleaning up the snapshot.
 */
export function readOpenWebUiKnowledgeRag(
  sourceRootInput: string,
  opts: ReadOpenWebUiSourceOptions = {},
): ReadOpenWebUiKnowledgeRagResult {
  const read = readOpenWebUiSource(sourceRootInput, opts,);
  try {
    const extraction = extractOpenWebUiKnowledgeRagFromSnapshot(read.snapshotPath, {
      sourceRoot: read.sourceRoot,
      homePath: opts.redactHomePath === undefined ? defaultRedactHomePath() : opts.redactHomePath,
    },);

    return {
      ...extraction,
      manifest: read.manifest,
      sourceRoot: read.sourceRoot,
      snapshotPath: read.snapshotPath,
      cleanup: read.cleanup,
    };
  } catch (err) {
    read.cleanup();
    throw err;
  }
}

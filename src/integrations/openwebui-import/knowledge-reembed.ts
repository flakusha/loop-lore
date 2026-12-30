// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 735
// Cohesive re-embed planner: vector inventory/disposition and source-record rewriting are one pass over the RAG extraction.

import { Database, } from "bun:sqlite";
import { createHash, } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { safeJsonStringify, } from "../../utils";
import {
  defaultRedactHomePath,
  OpenWebUiImportError,
  redactHomePath,
  resolvePathWithinRoot,
  resolveSourceRoot,
} from "./redaction";
import { openReadOnlySqlite, readOpenWebUiSource, } from "./source-reader";
import type { OpenWebUiSourceManifest, ReadOpenWebUiSourceOptions, } from "./types";
import { asTrimmedString, } from "./value-helpers";

import { hasTable, tableColumns, } from "./sqlite-helpers";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 735
// Cohesive re-embed planner: vector inventory/disposition and source-record rewriting are one pass over the RAG extraction.


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 735
// Cohesive re-embed planner: vector inventory/disposition and source-record rewriting are one pass over the RAG extraction.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 735
// Cohesive re-embed planner: vector inventory/disposition and source-record rewriting are one pass over the RAG extraction.

const SOURCE = "openwebui" as const;

export const KNOWLEDGE_REEMBED_OPT_IN_WARNING =
  "Knowledge re-embed/import skipped (explicit opt-in not enabled). Pass optIn: true to extract/re-embed.";
export const KNOWLEDGE_REEMBED_SENSITIVE_WARNING =
  "Knowledge re-embed reads source files and may expose personal/sensitive content to the configured embedding/indexing pipeline; run only with explicit operator opt-in.";
export const KNOWLEDGE_REEMBED_NO_PIPELINE_WARNING =
  "No loop-lore RAG ingest pipeline is wired; records are reported as rebuild_required (no embeddings were created).";
export const KNOWLEDGE_VECTOR_NOT_IMPORTED_WARNING =
  "OpenWebUI vector_db collections are model-specific and are never imported; rebuild embeddings from source files.";

const HNSW_BINARY_EXTENSIONS: Record<string, true> = {
  ".bin": true,
  ".pickle": true,
  ".pkl": true,
  ".hnsw": true,
};

export type OpenWebUiVectorCollectionKind =
  | "web_search_cache"
  | "user_memory"
  | "knowledge"
  | "unknown";

export type OpenWebUiVectorCollectionDisposition =
  | "rebuild_not_import"
  | "existence_signal_only";

export interface OpenWebUiVectorCollectionInventoryItem {
  name: string;
  kind: OpenWebUiVectorCollectionKind;
  /** Always non-import. Embeddings are not portable; web-search cache is skipped. */
  disposition: OpenWebUiVectorCollectionDisposition;
  reason: string;
}

export interface OpenWebUiVectorDbInventory {
  /** True when a vector_db directory exists under source root. */
  present: boolean;
  /** Collection directory names observed (no file contents read). */
  collectionNames: string[];
  collections: OpenWebUiVectorCollectionInventoryItem[];
  /** True when chroma.sqlite3 exists (metadata signal only; never imported). */
  chromaSqlitePresent: boolean;
  /** Names rejected as unsafe path segments (path traversal / separators). */
  rejectedNames: string[];
  warnings: string[];
}

export type OpenWebUiKnowledgeRecordStatus =
  | "ready_for_ingest"
  | "rebuild_required"
  | "ingested"
  | "skipped"
  | "failed";

export interface OpenWebUiKnowledgeSourceRecord {
  kind: "knowledge_file";
  source: "openwebui";
  sourceFileId: string;
  /** Primary (deterministically first) linked knowledge id, if any. */
  sourceKnowledgeId: string | null;
  /** Primary (deterministically first) linked knowledge name, if any. */
  sourceKnowledgeName: string | null;
  /** All linked knowledge ids for this file (deterministic order, deduped). */
  linkedKnowledgeIds: string[];
  /** Knowledge names aligned to `linkedKnowledgeIds` (null when unknown). */
  linkedKnowledgeNames: Array<string | null>;
  sourceUserId: string | null;
  filename: string | null;
  /** Absolute resolved path under source root (real path). Internal/use-only. */
  resolvedPath: string;
  /** Source-root-relative path for reports (no home/user path segments). */
  relativePath: string;
  sizeBytes: number;
  sha256: string;
  status: OpenWebUiKnowledgeRecordStatus;
  assetId?: string;
  error?: string;
}

export interface OpenWebUiKnowledgeIngestResult {
  status: "ingested" | "skipped" | "failed";
  assetId?: string;
  error?: string;
}

export type OpenWebUiKnowledgeIngestFn = (
  record: OpenWebUiKnowledgeSourceRecord,
) => Promise<OpenWebUiKnowledgeIngestResult>;

export interface OpenWebUiKnowledgeReembedPlan {
  optIn: boolean;
  /** True when an ingest callback was supplied and opt-in was enabled. */
  ingestAttempted: boolean;
  /** True when ingest was requested but no pipeline callback was provided. */
  rebuildRequired: boolean;
  vectorDb: OpenWebUiVectorDbInventory;
  records: OpenWebUiKnowledgeSourceRecord[];
  warnings: string[];
  counts: {
    vectorCollections: number;
    webSearchCollections: number;
    userMemoryCollections: number;
    knowledgeCollections: number;
    unknownCollections: number;
    knowledgeRows: number;
    eligibleFiles: number;
    ingested: number;
    skipped: number;
    failed: number;
    rebuildRequired: number;
  };
}

export interface ExtractOpenWebUiKnowledgeReembedOptions {
  /** Explicit opt-in. Must be true to perform any read/ingest action. */
  optIn?: boolean;
  /** Injected ingest callback (real loop-lore RAG/asset ingest when available). */
  ingest?: OpenWebUiKnowledgeIngestFn;
  /** Restrict to one OpenWebUI user id (best-effort, when column exists). */
  userId?: string;
  /** Home path to redact from warning strings. Default: `process.env.HOME`. Pass `null` to disable. */
  homePath?: string | null;
}

export interface ReadOpenWebUiKnowledgeReembedResult extends OpenWebUiKnowledgeReembedPlan {
  /** Null when `optIn` is false (no snapshot/DB read occurred). */
  manifest: OpenWebUiSourceManifest | null;
  /** Null when `optIn` is false (no snapshot/DB read occurred). */
  sourceRoot: string | null;
  /** Null when `optIn` is false (no snapshot/DB read occurred). */
  snapshotPath: string | null;
  cleanup: () => void;
}

interface FileRow {
  id: string;
  user_id: string | null;
  filename: string | null;
  path: string | null;
  hash: string | null;
}

interface KnowledgeRow {
  id: string;
  user_id: string | null;
  name: string | null;
}

interface KnowledgeFileRow {
  id: string | null;
  knowledge_id: string | null;
  file_id: string | null;
  user_id: string | null;
}

function colExpr(cols: Set<string>, name: string, alias: string,): string {
  return cols.has(name,) ? name : `NULL AS ${alias}`;
}

/** Classify an OpenWebUI vector_db collection directory name. Pure, deterministic. */
export function classifyOpenWebUiVectorCollection(
  name: string,
): Pick<OpenWebUiVectorCollectionInventoryItem, "kind" | "disposition" | "reason"> {
  if (name.startsWith("web-search-",)) {
    return {
      kind: "web_search_cache",
      disposition: "rebuild_not_import",
      reason: "Ephemeral web-search cache; skip (not imported, not re-embedded).",
    };
  }

  if (name.startsWith("user-memory-",) || name === "user-memory") {
    return {
      kind: "user_memory",
      disposition: "existence_signal_only",
      reason: "User-memory vector collection may be used only as existence signal, not as data source.",
    };
  }

  // Conservative default: treat unknown collections as knowledge-like candidates
  // that still must NOT be imported as vectors; they require rebuild from source.
  return {
    kind: "knowledge",
    disposition: "rebuild_not_import",
    reason: "Collection embeddings are model-specific; rebuild from source files, do not import vectors.",
  };
}

/**
 * Inventory vector_db collections by directory name only.
 * NEVER reads HNSW/binary segment contents and NEVER imports vectors.
 * @throws {OpenWebUiImportError} When the vector_db directory exists but cannot be read.
 */
export function inventoryOpenWebUiVectorDb(sourceRootInput: string,): OpenWebUiVectorDbInventory {
  const sourceRoot = resolveSourceRoot(sourceRootInput,);
  const vectorDbPath = path.join(sourceRoot, "vector_db",);
  const warnings: string[] = [];

  let st: fs.Stats;
  try {
    st = fs.statSync(vectorDbPath,);
  } catch (err) {
    const enoent = typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT";
    if (enoent) {
      return {
        present: false,
        collectionNames: [],
        collections: [],
        chromaSqlitePresent: false,
        rejectedNames: [],
        warnings: [],
      };
    }

    throw new OpenWebUiImportError(
      "Failed to inspect OpenWebUI vector_db directory",
      err instanceof Error ? err.message : String(err,),
    );
  }

  if (!st.isDirectory()) {
    throw new OpenWebUiImportError(
      "OpenWebUI vector_db path exists but is not a directory",
      vectorDbPath,
    );
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(vectorDbPath, { withFileTypes: true, },);
  } catch (err) {
    throw new OpenWebUiImportError(
      "Failed to read OpenWebUI vector_db directory",
      err instanceof Error ? err.message : String(err,),
    );
  }

  const collectionNames: string[] = [];
  const collections: OpenWebUiVectorCollectionInventoryItem[] = [];
  const rejectedNames: string[] = [];
  let chromaSqlitePresent = false;

  for (const entry of entries) {
    const name = entry.name;
    if (
      name === "" || name === "." || name === ".." || name.includes("/",) || name.includes("\\",) ||
      name.includes("\0",)
    ) {
      rejectedNames.push(name,);
      const nameJson = safeJsonStringify(name,);
      warnings.push(`Skipped unsafe vector_db entry name: ${nameJson.ok ? nameJson.value : String(name,)}`,);
      continue;
    }

    if (entry.isFile() && name === "chroma.sqlite3") {
      chromaSqlitePresent = true;
      continue;
    }

    // Only directory entries are collections. Ignore files/symlinks/others.
    if (!entry.isDirectory()) {
      // Non-collection files are ignored (never read as embeddings).
      continue;
    }

    collectionNames.push(name,);
    const classified = classifyOpenWebUiVectorCollection(name,);
    collections.push({ name, ...classified, },);
  }

  collectionNames.sort((a, b,) => a.localeCompare(b,));
  collections.sort((a, b,) => a.name.localeCompare(b.name,));
  rejectedNames.sort((a, b,) => a.localeCompare(b,));

  if (collections.length > 0) {
    warnings.push(KNOWLEDGE_VECTOR_NOT_IMPORTED_WARNING,);
  }

  return {
    present: true,
    collectionNames,
    collections,
    chromaSqlitePresent,
    rejectedNames,
    warnings,
  };
}

function readKnowledgeRows(db: Database, userId?: string,): KnowledgeRow[] {
  if (!hasTable(db, "knowledge",)) { return []; }
  const cols = tableColumns(db, "knowledge",);
  if (!cols.has("id",)) { return []; }
  const where = userId && cols.has("user_id",) ? " WHERE user_id = ?" : "";
  const sql = `
    SELECT
      ${colExpr(cols, "id", "id",)} AS id,
      ${colExpr(cols, "user_id", "user_id",)} AS user_id,
      ${colExpr(cols, "name", "name",)} AS name
    FROM knowledge${where}
    ORDER BY id ASC
  `;

  const q = db.query<KnowledgeRow, [string,] | []>(sql,);
  return userId && cols.has("user_id",) ? q.all(userId,) : q.all();
}

function readKnowledgeFileRows(db: Database, userId?: string,): KnowledgeFileRow[] {
  // Support both possible table names defensively.
  const table = hasTable(db, "knowledge_file",)
    ? "knowledge_file"
    : hasTable(db, "knowledge_files",)
    ? "knowledge_files"
    : null;

  if (!table) { return []; }
  const cols = tableColumns(db, table,);
  if (!cols.has("file_id",) && !cols.has("id",)) { return []; }
  const where = userId && cols.has("user_id",) ? " WHERE user_id = ?" : "";
  const sql = `
    SELECT
      ${colExpr(cols, "id", "id",)} AS id,
      ${colExpr(cols, "knowledge_id", "knowledge_id",)} AS knowledge_id,
      ${colExpr(cols, "file_id", "file_id",)} AS file_id,
      ${colExpr(cols, "user_id", "user_id",)} AS user_id
    FROM "${table}"${where}
    ORDER BY knowledge_id ASC, file_id ASC, id ASC
  `;

  const q = db.query<KnowledgeFileRow, [string,] | []>(sql,);
  return userId && cols.has("user_id",) ? q.all(userId,) : q.all();
}

function readFilesByIds(db: Database, fileIds: string[],): Map<string, FileRow> {
  const out = new Map<string, FileRow>();
  if (fileIds.length === 0 || !hasTable(db, "file",)) { return out; }
  const cols = tableColumns(db, "file",);
  if (!cols.has("id",)) { return out; }

  const select = [
    colExpr(cols, "id", "id",) + " AS id",
    colExpr(cols, "user_id", "user_id",) + " AS user_id",
    colExpr(cols, "filename", "filename",) + " AS filename",
    colExpr(cols, "path", "path",) + " AS path",
    colExpr(cols, "hash", "hash",) + " AS hash",
  ].join(", ",);

  // Chunk to avoid oversized parameter lists.
  const chunkSize = 200;
  for (let i = 0; i < fileIds.length; i += chunkSize) {
    const chunk = fileIds.slice(i, i + chunkSize,);
    const placeholders = chunk.map(() => "?").join(", ",);
    const rows = db
      .query<FileRow, string[]>(`SELECT ${select} FROM file WHERE id IN (${placeholders})`,)
      .all(...chunk,);

    for (const row of rows) {
      const id = asTrimmedString(row.id,);
      if (!id) { continue; }
      out.set(id, {
        id,
        user_id: asTrimmedString(row.user_id,),
        filename: asTrimmedString(row.filename,),
        path: asTrimmedString(row.path,),
        hash: asTrimmedString(row.hash,),
      },);
    }
  }

  return out;
}

/**
 * Plan OpenWebUI knowledge re-embed from a read-only DB.
 *
 * Safety invariants:
 * - Explicit opt-in required (`optIn: true`) before reading source files / ingesting.
 * - No Chroma/HNSW/vector binary reads; vector_db is inventoried by names only.
 * - No secret columns selected (`file.data`, auth/config secrets never read).
 * - Source file paths are resolved under source root (realpath confined).
 * - No automatic embedding run; ingest happens only via injected callback.
 * @throws {OpenWebUiImportError} When the source root or vector_db inventory cannot be read.
 */
export function planOpenWebUiKnowledgeReembedFromDb(
  db: Database,
  sourceRootInput: string,
  opts: ExtractOpenWebUiKnowledgeReembedOptions = {},
): OpenWebUiKnowledgeReembedPlan {
  const homePath = opts.homePath === undefined ? (defaultRedactHomePath() ?? undefined) : opts.homePath;
  const optIn = opts.optIn === true;
  const warnings: string[] = [];

  if (!optIn) {
    warnings.push(KNOWLEDGE_REEMBED_OPT_IN_WARNING,);
    const vectorDb: OpenWebUiVectorDbInventory = {
      present: false,
      collectionNames: [],
      collections: [],
      chromaSqlitePresent: false,
      rejectedNames: [],
      warnings: [],
    };

    return {
      optIn: false,
      ingestAttempted: false,
      rebuildRequired: false,
      vectorDb,
      records: [],
      warnings,
      counts: countPlan(vectorDb, [], false, false,),
    };
  }

  const vectorDb = inventoryOpenWebUiVectorDb(sourceRootInput,);
  for (const w of vectorDb.warnings) { warnings.push(redactHomePath(w, homePath,),); }

  warnings.push(KNOWLEDGE_REEMBED_SENSITIVE_WARNING,);
  if (!opts.ingest) {
    warnings.push(KNOWLEDGE_REEMBED_NO_PIPELINE_WARNING,);
  }

  // Resolve source root once for confined path checks.
  const sourceRoot = resolveSourceRoot(sourceRootInput,);

  const knowledgeRows = readKnowledgeRows(db, opts.userId,);
  const knowledgeNameById = new Map<string, string | null>();
  for (const row of knowledgeRows) {
    const id = asTrimmedString(row.id,);
    if (!id) { continue; }
    knowledgeNameById.set(id, asTrimmedString(row.name,),);
  }

  const knowledgeFileRows = readKnowledgeFileRows(db, opts.userId,);
  const linkedFileIds: string[] = [];
  const seenFileIds = new Set<string>();
  const linksByFileId = new Map<string, KnowledgeFileRow[]>();

  for (const row of knowledgeFileRows) {
    const fileId = asTrimmedString(row.file_id,);
    if (!fileId) {
      warnings.push("Skipped knowledge_file row with missing file_id.",);
      continue;
    }

    const list = linksByFileId.get(fileId,) ?? [];
    list.push(row,);
    linksByFileId.set(fileId, list,);

    if (!seenFileIds.has(fileId,)) {
      seenFileIds.add(fileId,);
      linkedFileIds.push(fileId,);
    }
  }

  if (!hasTable(db, "knowledge",) && !hasTable(db, "knowledge_file",) && !hasTable(db, "knowledge_files",)) {
    warnings.push("OpenWebUI knowledge tables are missing; no knowledge file rows to re-embed.",);
  } else if (knowledgeFileRows.length === 0) {
    warnings.push("No OpenWebUI knowledge_file rows found; no knowledge files to re-embed.",);
  }

  const filesById = readFilesByIds(db, linkedFileIds,);
  const records: OpenWebUiKnowledgeSourceRecord[] = [];

  // Deterministic iteration by sorted file id.
  linkedFileIds.sort((a, b,) => a.localeCompare(b,));

  for (const fileId of linkedFileIds) {
    const links = (linksByFileId.get(fileId,) ?? []).slice().sort((a, b,) => {
      const ak = asTrimmedString(a.knowledge_id,) ?? "";
      const bk = asTrimmedString(b.knowledge_id,) ?? "";
      return ak.localeCompare(bk,) || (asTrimmedString(a.id,) ?? "").localeCompare(asTrimmedString(b.id,) ?? "",);
    },);

    const primaryLink = links[0];
    const seenKnowledgeIds = new Set<string>();
    const linkedKnowledgeIds: string[] = [];
    for (const link of links) {
      const kid = asTrimmedString(link.knowledge_id,);
      if (!kid || seenKnowledgeIds.has(kid,)) { continue; }
      seenKnowledgeIds.add(kid,);
      linkedKnowledgeIds.push(kid,);
    }

    const linkedKnowledgeNames = linkedKnowledgeIds.map((kid,) => knowledgeNameById.get(kid,) ?? null);
    const sourceKnowledgeId = linkedKnowledgeIds[0] ?? asTrimmedString(primaryLink?.knowledge_id,) ?? null;
    const sourceKnowledgeName = sourceKnowledgeId ? (knowledgeNameById.get(sourceKnowledgeId,) ?? null) : null;

    const file = filesById.get(fileId,);
    if (!file) {
      warnings.push(`Skipped knowledge file ${fileId}: referenced file row not found.`,);
      continue;
    }

    const sourcePath = asTrimmedString(file.path,);
    if (!sourcePath) {
      warnings.push(`Skipped knowledge file ${fileId}: file.path is missing.`,);
      continue;
    }

    let resolvedPath: string;
    try {
      resolvedPath = resolvePathWithinRoot(sourceRoot, sourcePath,);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err,);
      warnings.push(redactHomePath(`Skipped knowledge file ${fileId}: unsafe source path (${msg}).`, homePath,),);
      continue;
    }

    if (HNSW_BINARY_EXTENSIONS[path.extname(resolvedPath,).toLowerCase()] === true) {
      warnings.push(
        `Skipped knowledge file ${fileId}: HNSW/vector binary is not importable (${path.basename(resolvedPath,)}).`,
      );

      continue;
    }

    let st: fs.Stats;
    try {
      st = fs.statSync(resolvedPath,);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err,);
      warnings.push(
        redactHomePath(`Skipped knowledge file ${fileId}: cannot stat source file (${msg}).`, homePath,),
      );

      continue;
    }

    if (!st.isFile()) {
      warnings.push(`Skipped knowledge file ${fileId}: resolved path is not a regular file.`,);
      continue;
    }

    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(resolvedPath,);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err,);
      warnings.push(
        redactHomePath(`Skipped knowledge file ${fileId}: cannot read/hash source file (${msg}).`, homePath,),
      );

      continue;
    }

    const sha256 = createHash("sha256",).update(bytes,).digest("hex",);
    const relativePath = path.relative(sourceRoot, resolvedPath,).split(path.sep,).join("/",);
    if (relativePath === "" || relativePath.startsWith("..",) || path.isAbsolute(relativePath,)) {
      throw new OpenWebUiImportError("Resolved knowledge file escaped source root", relativePath,);
    }

    records.push({
      kind: "knowledge_file",
      source: SOURCE,
      sourceFileId: fileId,
      sourceKnowledgeId,
      sourceKnowledgeName,
      linkedKnowledgeIds,
      linkedKnowledgeNames,
      sourceUserId: asTrimmedString(file.user_id,) ?? asTrimmedString(primaryLink?.user_id,) ?? null,
      filename: asTrimmedString(file.filename,) ?? path.basename(resolvedPath,),
      resolvedPath,
      relativePath,
      sizeBytes: bytes.byteLength,
      sha256,
      status: opts.ingest ? "ready_for_ingest" : "rebuild_required",
    },);
  }

  // Deterministic final ordering.
  records.sort((a, b,) =>
    (a.sourceKnowledgeId ?? "").localeCompare(b.sourceKnowledgeId ?? "",) ||
    a.sourceFileId.localeCompare(b.sourceFileId,) ||
    a.relativePath.localeCompare(b.relativePath,)
  );

  return {
    optIn: true,
    ingestAttempted: false,
    rebuildRequired: !opts.ingest,
    vectorDb,
    records,
    warnings,
    counts: countPlan(vectorDb, records, !opts.ingest, false,),
  };
}

function countPlan(
  vectorDb: OpenWebUiVectorDbInventory,
  records: readonly OpenWebUiKnowledgeSourceRecord[],
  rebuildRequired: boolean,
  ingestAttempted: boolean,
): OpenWebUiKnowledgeReembedPlan["counts"] {
  let webSearchCollections = 0;
  let userMemoryCollections = 0;
  let knowledgeCollections = 0;
  let unknownCollections = 0;
  for (const c of vectorDb.collections) {
    if (c.kind === "web_search_cache") { webSearchCollections += 1; }
    else if (c.kind === "user_memory") { userMemoryCollections += 1; }
    else if (c.kind === "knowledge") { knowledgeCollections += 1; }
    else { unknownCollections += 1; }
  }

  let ingested = 0;
  let skipped = 0;
  let failed = 0;
  let rebuildCount = 0;
  for (const r of records) {
    if (r.status === "ingested") { ingested += 1; }
    else if (r.status === "skipped") { skipped += 1; }
    else if (r.status === "failed") { failed += 1; }
    else if (r.status === "rebuild_required") { rebuildCount += 1; }
  }

  // When not ingested yet but rebuild is required, count ready records as rebuild_required.
  if (rebuildRequired && !ingestAttempted) {
    rebuildCount = records.filter((r,) => r.status === "rebuild_required" || r.status === "ready_for_ingest").length;
  }

  return {
    vectorCollections: vectorDb.collections.length,
    webSearchCollections,
    userMemoryCollections,
    knowledgeCollections,
    unknownCollections,
    knowledgeRows: records.length,
    eligibleFiles: records.length,
    ingested,
    skipped,
    failed,
    rebuildRequired: rebuildCount,
  };
}

/**
 * Explicit opt-in re-embed/import action.
 *
 * - Without `optIn: true`: returns a no-op plan (no reads of source files, no ingest).
 * - With `optIn: true` and no `ingest` callback: returns an ingestible plan marked rebuild_required.
 * - With `optIn: true` and `ingest` callback: invokes ingest per eligible record (deterministic order).
 *
 * Never imports Chroma/HNSW vectors. Never reads secrets. Paths are source-root confined.
 */
export async function reembedOpenWebUiKnowledgeFromDb(
  db: Database,
  sourceRootInput: string,
  opts: ExtractOpenWebUiKnowledgeReembedOptions = {},
): Promise<OpenWebUiKnowledgeReembedPlan> {
  const plan = planOpenWebUiKnowledgeReembedFromDb(db, sourceRootInput, opts,);
  if (!plan.optIn || !opts.ingest) {
    return plan;
  }

  const warnings = [...plan.warnings,];
  let ingested = 0;
  let skipped = 0;
  let failed = 0;

  const records: OpenWebUiKnowledgeSourceRecord[] = [];
  for (const record of plan.records) {
    try {
      const result = await opts.ingest(record,);
      if (result.status === "ingested") {
        ingested += 1;
        records.push({ ...record, status: "ingested", assetId: result.assetId, error: undefined, },);
      } else if (result.status === "skipped") {
        skipped += 1;
        records.push({ ...record, status: "skipped", assetId: result.assetId, error: result.error, },);
      } else {
        failed += 1;
        const msg = result.error ?? "ingest failed";
        warnings.push(`Ingest failed for ${record.sourceFileId}: ${msg}`,);
        records.push({ ...record, status: "failed", error: msg, },);
      }
    } catch (err) {
      failed += 1;
      const msg = err instanceof Error ? err.message : String(err,);
      warnings.push(`Ingest threw for ${record.sourceFileId}: ${msg}`,);
      records.push({ ...record, status: "failed", error: msg, },);
    }
  }

  return {
    ...plan,
    ingestAttempted: true,
    rebuildRequired: false,
    records,
    warnings,
    counts: {
      ...plan.counts,
      ingested,
      skipped,
      failed,
      rebuildRequired: 0,
      knowledgeRows: records.length,
      eligibleFiles: records.length,
    },
  };
}

/**
 * Explicit opt-in re-embed/import action from a snapshot DB path.
 * Caller owns snapshot lifecycle; this only opens/closes the DB.
 */
export async function reembedOpenWebUiKnowledgeFromSnapshot(
  snapshotPath: string,
  sourceRootInput: string,
  opts: ExtractOpenWebUiKnowledgeReembedOptions = {},
): Promise<OpenWebUiKnowledgeReembedPlan> {
  if (opts.optIn !== true) {
    // No DB read needed for a no-op.
    const warnings = [KNOWLEDGE_REEMBED_OPT_IN_WARNING,];
    const vectorDb: OpenWebUiVectorDbInventory = {
      present: false,
      collectionNames: [],
      collections: [],
      chromaSqlitePresent: false,
      rejectedNames: [],
      warnings: [],
    };

    return {
      optIn: false,
      ingestAttempted: false,
      rebuildRequired: false,
      vectorDb,
      records: [],
      warnings,
      counts: countPlan(vectorDb, [], false, false,),
    };
  }

  const db = openReadOnlySqlite(snapshotPath,);
  try {
    return await reembedOpenWebUiKnowledgeFromDb(db, sourceRootInput, opts,);
  } finally {
    db.close();
  }
}

/**
 * Snapshot an OpenWebUI source and run the explicit opt-in knowledge re-embed/import.
 * Caller owns cleanup().
 *
 * @throws {OpenWebUiImportError} When source validation, snapshotting, or extraction fails.
 */
export async function reembedOpenWebUiKnowledge(
  sourceRootInput: string,
  opts: ReadOpenWebUiSourceOptions & ExtractOpenWebUiKnowledgeReembedOptions = {},
): Promise<ReadOpenWebUiKnowledgeReembedResult> {
  // Explicit opt-in gate before touching the source.
  if (opts.optIn !== true) {
    // No snapshot, no DB open. Return a no-op without side effects.
    const warnings = [KNOWLEDGE_REEMBED_OPT_IN_WARNING,];
    const vectorDb: OpenWebUiVectorDbInventory = {
      present: false,
      collectionNames: [],
      collections: [],
      chromaSqlitePresent: false,
      rejectedNames: [],
      warnings: [],
    };

    return {
      optIn: false,
      ingestAttempted: false,
      rebuildRequired: false,
      vectorDb,
      records: [],
      warnings,
      counts: countPlan(vectorDb, [], false, false,),
      manifest: null,
      sourceRoot: null,
      snapshotPath: null,
      cleanup: () => undefined,
    };
  }

  const source = readOpenWebUiSource(sourceRootInput, {
    redactHomePath: opts.redactHomePath,
    tmpDir: opts.tmpDir,
  },);

  const db = openReadOnlySqlite(source.snapshotPath,);
  try {
    const plan = await reembedOpenWebUiKnowledgeFromDb(db, source.sourceRoot, opts,);
    return {
      ...plan,
      manifest: source.manifest,
      sourceRoot: source.sourceRoot,
      snapshotPath: source.snapshotPath,
      cleanup: source.cleanup,
    };
  } catch (error) {
    try {
      source.cleanup();
    } catch {
      // preserve original error
    }

    if (error instanceof OpenWebUiImportError) { throw error; }
    throw new OpenWebUiImportError(
      "Failed to plan/re-embed OpenWebUI knowledge",
      error instanceof Error ? error.message : String(error,),
    );
  } finally {
    db.close();
  }
}

/** Alias with explicit action name for call sites that prefer "import/reembed" phrasing. */
export const importOpenWebUiKnowledgeWithExplicitReembed = reembedOpenWebUiKnowledge;

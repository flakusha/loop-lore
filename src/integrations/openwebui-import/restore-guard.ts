// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import fs from "node:fs";
import path from "node:path";
import { OpenWebUiImportError, } from "./redaction";

/** Result of inspecting a SQLite file for OpenWebUI schema signatures. */
export interface OpenWebUiRestoreTargetDetection {
  /** True only when signature evidence positively identifies an OpenWebUI DB. */
  isOpenWebUiDb: boolean;
  /** Human-readable evidence (matched markers/tables). */
  reasons: string[];
  /** Matched OpenWebUI signature tables (subset of chat_message/chat/auth). */
  matchedTables: string[];
  hasAlembicVersion: boolean;
  /** Filename looks like `webui.db*`; hint only, never authoritative. */
  nameHint: boolean;
}

const OPENWEBUI_SIGNATURE_TABLES = ["chat_message", "chat", "auth",] as const;

const RESTORE_REFUSAL_MESSAGE =
  "Refusing to restore an OpenWebUI database into loop-lore. OpenWebUI DBs are import sources, not loop-lore restore snapshots. Use the OpenWebUI extractor/import flow instead (do not use /api/admin/db/restore or copy webui.db into the loop-lore data dir).";

function isWebUiDbNameHint(value: string,): boolean {
  const base = path.basename(value,).toLowerCase();
  return base === "webui.db" || base.startsWith("webui.db.",) || base.startsWith("webui.db-",);
}

function tableExists(db: Database, name: string,): boolean {
  const row = db
    .query<{ name: string }, [string,]>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
    )
    .get(name,);

  return row?.name === name;
}

function detectFromDb(db: Database, nameHintSource?: string,): OpenWebUiRestoreTargetDetection {
  const hasAlembicVersion = tableExists(db, "alembic_version",);
  const matchedTables = OPENWEBUI_SIGNATURE_TABLES.filter((t,) => tableExists(db, t,));
  const nameHint = nameHintSource ? isWebUiDbNameHint(nameHintSource,) : false;

  const reasons: string[] = [];
  if (hasAlembicVersion) { reasons.push("alembic_version table",); }
  for (const t of matchedTables) { reasons.push(`${t} table`,); }
  if (nameHint) { reasons.push(`name hint: ${path.basename(nameHintSource ?? "",)}`,); }

  // Signature is authoritative (name hint is not): alembic_version plus at least
  // one OpenWebUI signature table, OR multiple OpenWebUI signature tables.
  const hasSignatureTable = matchedTables.length > 0;
  const isOpenWebUiDb = (hasAlembicVersion && hasSignatureTable) || matchedTables.length >= 2;

  return { isOpenWebUiDb, reasons, matchedTables, hasAlembicVersion, nameHint, };
}

function detectFromPath(dbPath: string,): OpenWebUiRestoreTargetDetection {
  const resolved = path.resolve(dbPath,);
  let st: fs.Stats;
  try {
    st = fs.statSync(resolved,);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new OpenWebUiImportError(`Database path does not exist: ${resolved}`,);
    }

    throw new OpenWebUiImportError(`Database path is not accessible: ${resolved}`,);
  }

  if (!st.isFile()) {
    throw new OpenWebUiImportError(`Database path is not a file: ${resolved}`,);
  }

  const db = new Database(resolved, { readonly: true, },);
  try {
    return detectFromDb(db, resolved,);
  } finally {
    db.close();
  }
}

/**
 * Detect whether a SQLite DB is an OpenWebUI database (restore-misuse guard).
 * Signature is authoritative; `webui.db*` naming is only a hint.
 *
 * Accepts a DB file path or an already-open bun:sqlite Database.
 * @throws {OpenWebUiImportError} When the DB path is missing, inaccessible, not a file, or input is invalid.
 */
export function detectOpenWebUiRestoreTarget(input: string | Database,): OpenWebUiRestoreTargetDetection {
  if (input instanceof Database) {
    return detectFromDb(input,);
  }

  if (typeof input !== "string" || !input.trim()) {
    throw new OpenWebUiImportError("Database path is required",);
  }

  return detectFromPath(input,);
}

/**
 * Refuse to treat an OpenWebUI DB as a loop-lore restore snapshot.
 * Throws an actionable OpenWebUiImportError when OpenWebUI signatures are detected.
 * @throws {OpenWebUiImportError} When OpenWebUI signatures are detected (restore misuse).
 */
export function assertNotOpenWebUiRestoreTarget(input: string | Database, context?: string,): void {
  const detection = detectOpenWebUiRestoreTarget(input,);
  if (!detection.isOpenWebUiDb) { return; }

  const where = context?.trim() ? ` (${context.trim()})` : "";
  const evidence = detection.reasons.length > 0 ? ` Detected: ${detection.reasons.join(", ",)}.` : "";
  throw new OpenWebUiImportError(`${RESTORE_REFUSAL_MESSAGE}${where}${evidence}`,);
}

/** The refusal message constant, exported for tests/CLI reuse. */
export const OPENWEBUI_RESTORE_REFUSAL_MESSAGE = RESTORE_REFUSAL_MESSAGE;

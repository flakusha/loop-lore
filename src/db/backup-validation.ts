// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import fs from "node:fs";
import {
  detectOpenWebUiRestoreTarget,
  OPENWEBUI_RESTORE_REFUSAL_MESSAGE,
} from "../integrations/openwebui-import/restore-guard";

/** Magic bytes every SQLite 3 database file starts with. */
const SQLITE_HEADER = "SQLite format 3\0";
const HEADER_LENGTH = 16;

/**
 * Read the first bytes of `p` and check the SQLite 3 magic header.
 * @param p - candidate file path
 * @returns true when the file starts with the SQLite 3 magic string
 */
export function hasSqliteHeader(p: string,): boolean {
  if (!fs.existsSync(p,)) { return false; }
  const fd = fs.openSync(p, "r",);
  try {
    const buf = Buffer.alloc(HEADER_LENGTH,);
    const read = fs.readSync(fd, buf, 0, HEADER_LENGTH, 0,);
    return read === HEADER_LENGTH && buf.toString("latin1", 0, HEADER_LENGTH,) === SQLITE_HEADER;
  } finally {
    fs.closeSync(fd,);
  }
}

/** Thrown when a snapshot is structurally unusable for restore. */
export class InvalidSnapshotError extends Error {
  constructor(message: string,) {
    super(message,);
    this.name = "InvalidSnapshotError";
  }
}

/**
 * Stronger pre-restore validation than the magic-header check: require a
 * passing `PRAGMA integrity_check`, at least one user table, and the loop-lore
 * migration/chat/message tables so a foreign SQLite file cannot replace the
 * live DB.
 * @throws InvalidSnapshotError (path-free message) when the file is unusable
 */
export function validateSqliteSnapshot(p: string,): void {
  let db: Database;
  try {
    db = new Database(p, { readonly: true, },);
  } catch {
    throw new InvalidSnapshotError("Snapshot is not a readable SQLite database",);
  }

  try {
    if (db.query<{ integrity_check: string }, []>("PRAGMA integrity_check;",).get()?.integrity_check !== "ok") {
      throw new InvalidSnapshotError("Snapshot failed SQLite integrity check",);
    }

    // S10: OpenWebUI DBs are import sources, not loop-lore restore snapshots.
    const owui = detectOpenWebUiRestoreTarget(db,);
    if (owui.isOpenWebUiDb) {
      const evidence = owui.reasons.length > 0 ? ` Detected: ${owui.reasons.join(", ",)}.` : "";
      throw new InvalidSnapshotError(`${OPENWEBUI_RESTORE_REFUSAL_MESSAGE}${evidence}`,);
    }

    const tables = new Set(
      db.query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%';",
      ).all().map((row,) => row.name),
    );

    if (tables.size === 0 || ["kysely_migration", "chats", "messages",].some((name,) => !tables.has(name,))) {
      throw new InvalidSnapshotError(
        tables.size === 0 ? "Snapshot has no user tables" : "Snapshot is not a loop-lore database",
      );
    }

    const applied = db.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM kysely_migration;",).get()?.count ??
      0;

    if (applied === 0) { throw new InvalidSnapshotError("Snapshot has no applied migrations",); }
  } catch (err) {
    if (err instanceof InvalidSnapshotError) { throw err; }
    throw new InvalidSnapshotError("Snapshot is not a valid SQLite database",);
  } finally {
    db.close();
  }
}

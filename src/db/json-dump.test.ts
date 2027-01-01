// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { describe, expect, setDefaultTimeout, test, } from "bun:test";
import { Kysely, } from "kysely";
import { createHash, } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLogger, } from "../logger";
import { createSqliteDialect, type DB, } from "./index";
import {
  dumpDatabaseToJson,
  InvalidJsonDumpError,
  JSON_DUMP_FORMAT,
  JSON_DUMP_VERSION,
  jsonDumpDir,
  type JsonDumpManifest,
  resolveDumpDir,
  restoreDatabaseFromJson,
  validateDumpName,
} from "./json-dump";
import { runMigrations, } from "./migrate";

setDefaultTimeout(30_000,);

try {
  createLogger({ level: "error", },);
} catch {
  /* already initialized */
}

const ROOT_KEY = new Uint8Array([0, 1, 2, 253, 254, 255,],);
const SENDING_KEY = new Uint8Array([9, 8, 7, 6,],);
const MEMORY_VECTOR = new Uint8Array([4, 5, 6, 7,],);
const RAG_VECTOR = new Uint8Array([10, 20, 30,],);
const META_JSON = '{"a":1,"b":"c"}';
const BIG_INT = 9_007_199_254_740_993n;

interface FixtureHandles {
  live: Database;
  dir: string;
  livePath: string;
  backupDir: string;
  dumpDir: string;
}

async function seedLiveDatabase(livePath: string,): Promise<void> {
  const sqlite = new Database(livePath,);
  const db = new Kysely<DB>({ dialect: createSqliteDialect(sqlite,), },);
  try {
    await runMigrations(db,);
  } finally {
    await db.destroy();
  }

  const writer = new Database(livePath,);
  try {
    writer.run("INSERT INTO users (id, username, display_name) VALUES (?, ?, ?)", [
      "user-1",
      "fixture",
      "Fixture",
    ],);

    writer.run("INSERT INTO actors (id, display_name) VALUES (?, ?)", ["actor-1", "Fixture Actor",],);
    writer.run("INSERT INTO chats (id, name, created_by) VALUES (?, ?, ?)", [
      "chat-1",
      "Fixture Chat",
      "user-1",
    ],);

    writer.run("INSERT INTO chat_participants (chat_id, actor_id) VALUES (?, ?)", ["chat-1", "actor-1",],);

    // Hidden messages leave the counter triggers at zero, then deleting the
    // first one leaves a rowid gap (2, 3) that only explicit rowids preserve.
    const insertMessage = writer.prepare(
      "INSERT INTO messages (id, chat_id, actor_id, role, content, content_plaintext, visibility) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );

    insertMessage.run(
      "msg-gap-a",
      "chat-1",
      "actor-1",
      "user",
      "gap a",
      "gapfixturetoken",
      "hidden_by_user",
    );

    insertMessage.run(
      "msg-gap-b",
      "chat-1",
      "actor-1",
      "user",
      "gap b",
      "hiddenfixturetoken",
      "hidden_by_user",
    );

    writer.run("DELETE FROM messages WHERE id = ?", ["msg-gap-a",],);
    insertMessage.run(
      "msg-1",
      "chat-1",
      "actor-1",
      "user",
      "fixture message",
      "zanzibarfixturetoken",
      "visible",
    );

    writer.run(
      "INSERT INTO e2e_sessions (id, sender_actor_id, root_key, sending_chain_key) VALUES (?, ?, ?, ?)",
      ["e2e-1", "actor-1", ROOT_KEY, SENDING_KEY,],
    );

    writer.run("INSERT INTO actor_memories (id, actor_id, content) VALUES (?, ?, ?)", [
      "mem-1",
      "actor-1",
      "tide memory",
    ],);

    writer.run(
      "INSERT INTO memory_embeddings (memory_id, vector_blob, created_at) VALUES (?, ?, ?)",
      ["mem-1", MEMORY_VECTOR, 1700000000000,],
    );

    writer.run("INSERT INTO actor_lore_entries (id, actor_id, content, keys) VALUES (?, ?, ?, ?)", [
      "lore-1",
      "actor-1",
      "tide lore",
      "tide",
    ],);

    writer.run(
      "INSERT INTO rag_documents (id, source_kind, source_id, content_hash, status, meta_json, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ["rag-1", "fixture", "src-1", "hash-1", "ready", META_JSON, BIG_INT, 2n,],
    );

    writer.run(
      "INSERT INTO rag_chunks (id, document_id, chunk_index, content, content_hash, token_estimate, created_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
      ["chunk-1", "rag-1", 0, "tide chunk", "chunk-hash", 3, 1700000000000,],
    );

    writer.run(
      "INSERT INTO rag_chunk_embeddings (chunk_id, model, dimensions, vector_blob, created_at) VALUES (?, ?, ?, ?, ?)",
      ["chunk-1", "test-model", 4, RAG_VECTOR, 1700000000000,],
    );

    writer.run(
      "INSERT INTO actor_items (id, actor_id, name, item_type, metadata) VALUES (?, ?, ?, ?, ?)",
      ["item-1", "actor-1", "Test Blade", "weapon", '{"x":1}',],
    );
  } finally {
    writer.close();
  }
}

async function prepareFixture(): Promise<FixtureHandles> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "loop-lore-json-dump-",),);
  const livePath = path.join(dir, "live.db",);
  const backupDir = path.join(dir, "backups",);
  const dumpDir = path.join(dir, "dump",);
  await seedLiveDatabase(livePath,);
  const live = new Database(livePath,);
  return { live, dir, livePath, backupDir, dumpDir, };
}

function readManifest(dumpDir: string,): JsonDumpManifest {
  return JSON.parse(readFileSync(path.join(dumpDir, "manifest.json",), "utf8",),) as JsonDumpManifest;
}

async function disposeFixture(fixture: FixtureHandles,): Promise<void> {
  try {
    fixture.live.close();
  } catch {
    // Closed by restore.
  }

  rmSync(fixture.dir, { recursive: true, force: true, },);
}

async function restoreAndCatch(
  fixture: FixtureHandles,
  closeState: { closed: boolean },
): Promise<unknown> {
  try {
    await restoreDatabaseFromJson({
      dumpDir: fixture.dumpDir,
      livePath: fixture.livePath,
      sqlite: fixture.live,
      dir: fixture.backupDir,
      closeDb: async () => {
        closeState.closed = true;
        fixture.live.close();
      },
    },);
  } catch (error) {
    return error;
  }

  return null;
}

describe("JSON database dump/restore", () => {
  test("round-trips triggers, FTS rowids, BLOBs, 64-bit ints, JSON text, NULL, and FKs", async () => {
    const fixture = await prepareFixture();
    try {
      // Pre-dump sanity: counters, FTS and rowid gap are as seeded.
      const check = new Database(fixture.livePath,);
      let sourceRowids: Array<{ id: string; rowid: number }>;
      let sourceFtsRowids: Array<{ rowid: number; message_id: string }>;
      try {
        expect(
          check.query<{ visible_message_count: number }, []>(
            "SELECT visible_message_count FROM chats WHERE id = 'chat-1'",
          ).get()?.visible_message_count,
        ).toBe(1,);

        expect(
          check.query<{ unread_count: number }, []>(
            "SELECT unread_count FROM chat_participants WHERE chat_id = 'chat-1'",
          ).get()?.unread_count,
        ).toBe(1,);

        sourceRowids = check.query<{ id: string; rowid: number }, []>(
          "SELECT id, rowid FROM messages ORDER BY rowid",
        ).all();

        expect(sourceRowids,).toEqual([
          { id: "msg-gap-b", rowid: 2, },
          { id: "msg-1", rowid: 3, },
        ],);

        sourceFtsRowids = check.query<{ rowid: number; message_id: string }, []>(
          "SELECT rowid, message_id FROM messages_fts ORDER BY rowid",
        ).all();

        expect(sourceFtsRowids,).toEqual([
          { rowid: 2, message_id: "msg-gap-b", },
          { rowid: 3, message_id: "msg-1", },
        ],);

        expect(
          check.query<{ message_id: string }, []>(
            "SELECT message_id FROM messages_fts WHERE messages_fts MATCH 'zanzibarfixturetoken'",
          ).get()?.message_id,
        ).toBe("msg-1",);

        expect(
          check.query<{ message_id: string }, []>(
            "SELECT message_id FROM messages_fts WHERE messages_fts MATCH 'hiddenfixturetoken'",
          ).get()?.message_id,
        ).toBe("msg-gap-b",);
      } finally {
        check.close();
      }

      const dumpHandle = new Database(fixture.livePath,);
      const dumped = await dumpDatabaseToJson({
        sqlite: dumpHandle,
        outDir: fixture.dumpDir,
        gzip: true,
        instanceSlug: "fixture",
        now: new Date("2026-12-30T00:00:00.000Z",),
      },).finally(() => dumpHandle.close());

      expect(existsSync(dumped.manifestPath,),).toBe(true,);
      const manifest = readManifest(fixture.dumpDir,);
      expect(manifest.compression,).toBe("gzip",);
      expect(manifest.createdAt,).toBe("2026-12-30T00:00:00.000Z",);
      expect(manifest.tables.find((entry,) => entry.name === "messages")?.rowCount,).toBe(2,);

      let liveClosed = false;
      const result = await restoreDatabaseFromJson({
        dumpDir: fixture.dumpDir,
        livePath: fixture.livePath,
        sqlite: fixture.live,
        dir: fixture.backupDir,
        closeDb: async () => {
          liveClosed = true;
          fixture.live.close();
        },
      },);

      expect(liveClosed,).toBe(true,);
      expect(result.restartRequired,).toBe(true,);
      expect(result.preRestoreBackup,).toMatch(/\.db$/,);
      expect(existsSync(path.join(fixture.backupDir, result.preRestoreBackup,),),).toBe(true,);

      const restored = new Database(fixture.livePath, { readonly: true, },);
      try {
        // Counters were restored as data, not incremented again by the load.
        expect(
          restored.query<{ visible_message_count: number }, []>(
            "SELECT visible_message_count FROM chats WHERE id = 'chat-1'",
          ).get()?.visible_message_count,
        ).toBe(1,);

        expect(
          restored.query<{ unread_count: number }, []>(
            "SELECT unread_count FROM chat_participants WHERE chat_id = 'chat-1'",
          ).get()?.unread_count,
        ).toBe(1,);

        // Rowids and FTS-coupled rowids survived the rebuild.
        expect(
          restored.query<{ id: string; rowid: number }, []>(
            "SELECT id, rowid FROM messages ORDER BY rowid",
          ).all(),
        ).toEqual(sourceRowids,);

        expect(
          restored.query<{ rowid: number; message_id: string }, []>(
            "SELECT rowid, message_id FROM messages_fts ORDER BY rowid",
          ).all(),
        ).toEqual(sourceFtsRowids,);

        // All four FTS indexes are searchable after restore.
        expect(
          restored.query<{ message_id: string }, []>(
            "SELECT message_id FROM messages_fts WHERE messages_fts MATCH 'zanzibarfixturetoken'",
          ).get()?.message_id,
        ).toBe("msg-1",);

        expect(
          restored.query<{ memory_id: string }, []>(
            "SELECT memory_id FROM memories_fts WHERE memories_fts MATCH 'tide'",
          ).get()?.memory_id,
        ).toBe("mem-1",);

        expect(
          restored.query<{ entry_id: string }, []>(
            "SELECT entry_id FROM lore_fts WHERE lore_fts MATCH 'tide'",
          ).get()?.entry_id,
        ).toBe("lore-1",);

        expect(
          restored.query<{ chunk_id: string }, []>(
            "SELECT chunk_id FROM rag_chunks_fts WHERE rag_chunks_fts MATCH 'tide'",
          ).get()?.chunk_id,
        ).toBe("chunk-1",);

        // BLOB bytes round-trip exactly across every BLOB column.
        const sessionRow = restored.query<{ root_key: Uint8Array; sending_chain_key: Uint8Array }, []>(
          "SELECT root_key, sending_chain_key FROM e2e_sessions WHERE id = 'e2e-1'",
        ).get();

        expect(Array.from(sessionRow?.root_key ?? [],),).toEqual(Array.from(ROOT_KEY,),);
        expect(Array.from(sessionRow?.sending_chain_key ?? [],),).toEqual(Array.from(SENDING_KEY,),);
        expect(
          Array.from(
            restored.query<{ vector_blob: Uint8Array }, []>(
              "SELECT vector_blob FROM memory_embeddings WHERE memory_id = 'mem-1'",
            ).get()?.vector_blob ?? [],
          ),
        ).toEqual(Array.from(MEMORY_VECTOR,),);

        expect(
          Array.from(
            restored.query<{ vector_blob: Uint8Array }, []>(
              "SELECT vector_blob FROM rag_chunk_embeddings WHERE chunk_id = 'chunk-1'",
            ).get()?.vector_blob ?? [],
          ),
        ).toEqual(Array.from(RAG_VECTOR,),);

        // TEXT *_json payload stays an exact string and 64-bit integers survive.
        expect(
          restored.query<{ meta_json: string }, []>(
            "SELECT meta_json FROM rag_documents WHERE id = 'rag-1'",
          ).get()?.meta_json,
        ).toBe(META_JSON,);

        const bigIntStatement = restored.query<{ created_at: bigint }, []>(
          "SELECT created_at FROM rag_documents WHERE id = 'rag-1'",
        );

        bigIntStatement.safeIntegers(true,);
        expect(bigIntStatement.get()?.created_at,).toBe(BIG_INT,);

        // NULL survives as NULL.
        expect(
          restored.query<{ description: string | null }, []>(
            "SELECT description FROM actors WHERE id = 'actor-1'",
          ).get()?.description,
        ).toBeNull();

        // FK row survives and the FK is still valid.
        expect(
          restored.query<{ id: string }, []>(
            "SELECT ai.id FROM actor_items ai JOIN actors a ON a.id = ai.actor_id WHERE ai.id = 'item-1'",
          ).get()?.id,
        ).toBe("item-1",);

        expect(restored.query("PRAGMA foreign_key_check",).all(),).toEqual([],);
        expect(
          restored.query<{ integrity_check: string }, []>("PRAGMA integrity_check",).get()?.integrity_check,
        ).toBe("ok",);
      } finally {
        restored.close();
      }

      // Triggers were recreated: a new message increments the restored counter.
      const writable = new Database(fixture.livePath,);
      try {
        writable.run(
          "INSERT INTO messages (id, chat_id, actor_id, role, content, content_plaintext, visibility) VALUES (?, ?, ?, ?, ?, ?, ?)",
          ["msg-2", "chat-1", "actor-1", "user", "second message", "quuxfixturetoken", "visible",],
        );

        expect(
          writable.query<{ visible_message_count: number }, []>(
            "SELECT visible_message_count FROM chats WHERE id = 'chat-1'",
          ).get()?.visible_message_count,
        ).toBe(2,);

        expect(
          writable.query<{ unread_count: number }, []>(
            "SELECT unread_count FROM chat_participants WHERE chat_id = 'chat-1'",
          ).get()?.unread_count,
        ).toBe(2,);

        expect(
          writable.query<{ message_id: string }, []>(
            "SELECT message_id FROM messages_fts WHERE messages_fts MATCH 'quuxfixturetoken'",
          ).get()?.message_id,
        ).toBe("msg-2",);
      } finally {
        writable.close();
      }
    } finally {
      await disposeFixture(fixture,);
    }
  });

  test("dumps an uncompressed bundle and restores it", async () => {
    const fixture = await prepareFixture();
    try {
      const dumpHandle = new Database(fixture.livePath,);
      await dumpDatabaseToJson({ sqlite: dumpHandle, outDir: fixture.dumpDir, },).finally(() => dumpHandle.close());

      const manifest = readManifest(fixture.dumpDir,);
      expect(manifest.compression,).toBe("none",);
      expect(existsSync(path.join(fixture.dumpDir, "chats.jsonl",),),).toBe(true,);

      let liveClosed = false;
      await restoreDatabaseFromJson({
        dumpDir: fixture.dumpDir,
        livePath: fixture.livePath,
        sqlite: fixture.live,
        dir: fixture.backupDir,
        closeDb: async () => {
          liveClosed = true;
          fixture.live.close();
        },
      },);

      expect(liveClosed,).toBe(true,);

      const restored = new Database(fixture.livePath, { readonly: true, },);
      try {
        expect(restored.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM messages",).get()?.count,).toBe(2,);
        expect(
          restored.query<{ message_id: string }, []>(
            "SELECT message_id FROM messages_fts WHERE messages_fts MATCH 'zanzibarfixturetoken'",
          ).get()?.message_id,
        ).toBe("msg-1",);

        expect(
          restored.query<{ id: string; rowid: number }, []>(
            "SELECT id, rowid FROM messages ORDER BY rowid",
          ).all(),
        ).toEqual([
          { id: "msg-gap-b", rowid: 2, },
          { id: "msg-1", rowid: 3, },
        ],);
      } finally {
        restored.close();
      }
    } finally {
      await disposeFixture(fixture,);
    }
  });

  test("rejects checksum, manifest-shape, and row-count mismatches leaving the live DB untouched", async () => {
    const fixture = await prepareFixture();
    try {
      const dumpHandle = new Database(fixture.livePath,);
      await dumpDatabaseToJson({ sqlite: dumpHandle, outDir: fixture.dumpDir, },).finally(() => dumpHandle.close());

      const manifestPath = path.join(fixture.dumpDir, "manifest.json",);
      const originalManifestText = readFileSync(manifestPath, "utf8",);
      const originalManifest = JSON.parse(originalManifestText,) as JsonDumpManifest;
      const messagesFile = path.join(fixture.dumpDir, "messages.jsonl",);
      const originalMessages = readFileSync(messagesFile,);
      const closeState = { closed: false, };

      // Tampered table bytes fail the per-table SHA-256 check.
      writeFileSync(messagesFile, Buffer.concat([originalMessages, Buffer.from("\n",),],),);
      const checksumError = await restoreAndCatch(fixture, closeState,);
      if (!(checksumError instanceof Error)) { throw new Error("Expected checksum rejection",); }
      expect(checksumError,).toBeInstanceOf(InvalidJsonDumpError,);
      expect(checksumError.message,).toMatch(/checksum mismatch/i,);
      writeFileSync(messagesFile, originalMessages,);

      // Extra manifest keys fail strict envelope validation.
      const mutatedManifest = JSON.parse(originalManifestText,) as Record<string, unknown>;
      mutatedManifest.extra = true;
      writeFileSync(manifestPath, JSON.stringify(mutatedManifest,), "utf8",);
      const extraKeyError = await restoreAndCatch(fixture, closeState,);
      if (!(extraKeyError instanceof Error)) { throw new Error("Expected manifest rejection",); }
      expect(extraKeyError,).toBeInstanceOf(InvalidJsonDumpError,);
      expect(extraKeyError.message,).toMatch(/unexpected or missing keys/i,);

      // Column shape mismatch against the current migrated schema.
      const columnManifest = structuredClone(originalManifest,);
      const messagesMeta = columnManifest.tables.find((entry,) => entry.name === "messages");
      if (!messagesMeta) { throw new Error("Fixture manifest is missing messages",); }
      messagesMeta.columns = messagesMeta.columns.slice(0, -1,);
      writeFileSync(manifestPath, JSON.stringify(columnManifest,), "utf8",);
      const columnError = await restoreAndCatch(fixture, closeState,);
      if (!(columnError instanceof Error)) { throw new Error("Expected column rejection",); }
      expect(columnError,).toBeInstanceOf(InvalidJsonDumpError,);
      expect(columnError.message,).toMatch(/columns for messages/i,);

      // Row count mismatch against the table file's line count.
      const rowCountManifest = structuredClone(originalManifest,);
      const rowCountMeta = rowCountManifest.tables.find((entry,) => entry.name === "messages");
      if (!rowCountMeta) { throw new Error("Fixture manifest is missing messages",); }
      rowCountMeta.rowCount += 1;
      writeFileSync(manifestPath, JSON.stringify(rowCountManifest,), "utf8",);
      const rowCountError = await restoreAndCatch(fixture, closeState,);
      if (!(rowCountError instanceof Error)) { throw new Error("Expected row count rejection",); }
      expect(rowCountError,).toBeInstanceOf(InvalidJsonDumpError,);
      expect(rowCountError.message,).toMatch(/row count mismatch/i,);

      // A rewritten row with a dangling FK fails `PRAGMA foreign_key_check`.
      const actorItemsFile = path.join(fixture.dumpDir, "actor_items.jsonl",);
      const actorItemsText = readFileSync(actorItemsFile, "utf8",);
      const actorItemsRow = JSON.parse(actorItemsText.trimEnd(),) as { r: unknown; v: unknown[] };
      const fkManifest = structuredClone(originalManifest,);
      const actorItemsMeta = fkManifest.tables.find((entry,) => entry.name === "actor_items");
      if (!actorItemsMeta) { throw new Error("Fixture manifest is missing actor_items",); }
      const actorIdIndex = actorItemsMeta.columns.indexOf("actor_id",);
      actorItemsRow.v[actorIdIndex] = "missing-actor";
      const fkTamperedText = `${JSON.stringify(actorItemsRow,)}\n`;
      writeFileSync(actorItemsFile, fkTamperedText, "utf8",);
      actorItemsMeta.sha256 = createHash("sha256",).update(fkTamperedText,).digest("hex",);
      writeFileSync(manifestPath, JSON.stringify(fkManifest,), "utf8",);
      const fkError = await restoreAndCatch(fixture, closeState,);
      if (!(fkError instanceof Error)) { throw new Error("Expected foreign key rejection",); }
      expect(fkError,).toBeInstanceOf(InvalidJsonDumpError,);
      expect(fkError.message,).toMatch(/foreign key constraint/i,);

      expect(closeState.closed,).toBe(false,);
      expect(fixture.live.inTransaction,).toBe(false,);
      const check = new Database(fixture.livePath,);
      try {
        expect(check.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM users",).get()?.count,).toBe(1,);
        expect(check.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM messages",).get()?.count,).toBe(2,);
      } finally {
        check.close();
      }
    } finally {
      await disposeFixture(fixture,);
    }
  });

  test("rejects a dump whose migration fingerprint does not match", async () => {
    const fixture = await prepareFixture();
    try {
      const dumpHandle = new Database(fixture.livePath,);
      await dumpDatabaseToJson({ sqlite: dumpHandle, outDir: fixture.dumpDir, },).finally(() => dumpHandle.close());

      const manifestPath = path.join(fixture.dumpDir, "manifest.json",);
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8",),) as JsonDumpManifest;
      const first = manifest.migrations.names[0]!;
      manifest.migrations.hashes[first] = "0".repeat(64,);
      writeFileSync(manifestPath, JSON.stringify(manifest,), "utf8",);

      let liveClosed = false;
      let error: unknown;
      try {
        await restoreDatabaseFromJson({
          dumpDir: fixture.dumpDir,
          livePath: fixture.livePath,
          sqlite: fixture.live,
          dir: fixture.backupDir,
          closeDb: async () => {
            liveClosed = true;
            fixture.live.close();
          },
        },);
      } catch (caught) {
        error = caught;
      }

      if (!(error instanceof Error)) { throw new Error("Expected restore to reject",); }
      expect(error,).toBeInstanceOf(InvalidJsonDumpError,);
      expect(error.message,).toMatch(/migration fingerprint/i,);
      expect(liveClosed,).toBe(false,);
      expect(fixture.live.inTransaction,).toBe(false,);

      // The live database was left untouched by the rejected restore.
      const check = new Database(fixture.livePath,);
      try {
        expect(check.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM users",).get()?.count,).toBe(1,);
      } finally {
        check.close();
      }
    } finally {
      await disposeFixture(fixture,);
    }
  });

  test("exposes format constants and contained dump directory helpers", () => {
    expect(JSON_DUMP_FORMAT,).toBe("loop-lore-json-dump",);
    expect(JSON_DUMP_VERSION,).toBe(1,);
    expect(jsonDumpDir().endsWith(path.join("json",),),).toBe(true,);
    expect(validateDumpName("snapshot-1",),).toBe("snapshot-1",);
    expect(() => validateDumpName("../escape",)).toThrow(InvalidJsonDumpError,);

    const scratch = path.resolve(import.meta.dir, "..", "..", ".tmp",);
    mkdirSync(scratch, { recursive: true, },);
    const root = mkdtempSync(path.join(scratch, "dump-dir-",),);
    try {
      const bundle = path.join(root, "snap",);
      mkdirSync(bundle,);
      expect(resolveDumpDir(root, "snap",),).toBe(bundle,);
      expect(() => resolveDumpDir(root, "missing",)).toThrow(InvalidJsonDumpError,);
    } finally {
      rmSync(root, { recursive: true, force: true, },);
    }
  });
});

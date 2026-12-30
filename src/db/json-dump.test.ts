// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { describe, expect, setDefaultTimeout, test, } from "bun:test";
import { Kysely, } from "kysely";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLogger, } from "../logger";
import { createSqliteDialect, type DB, } from "./index";
import {
  dumpDatabaseToJson,
  InvalidJsonDumpError,
  type JsonDumpManifest,
  restoreDatabaseFromJson,
} from "./json-dump";
import { runMigrations, } from "./migrate";

setDefaultTimeout(30_000,);

try {
  createLogger({ level: "error", },);
} catch {
  /* already initialized */
}

const ROOT_KEY = new Uint8Array([0, 1, 2, 253, 254, 255,],);
const META_JSON = '{"a":1,"b":"c"}';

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
    writer.run("INSERT INTO users (id, username, display_name) VALUES (?, ?, ?)", ["user-1", "fixture", "Fixture",],);
    writer.run("INSERT INTO actors (id, display_name) VALUES (?, ?)", ["actor-1", "Fixture Actor",],);
    writer.run("INSERT INTO chats (id, name, created_by) VALUES (?, ?, ?)", ["chat-1", "Fixture Chat", "user-1",],);
    writer.run("INSERT INTO chat_participants (chat_id, actor_id) VALUES (?, ?)", ["chat-1", "actor-1",],);
    writer.run(
      "INSERT INTO messages (id, chat_id, actor_id, role, content, content_plaintext) VALUES (?, ?, ?, ?, ?, ?)",
      ["msg-1", "chat-1", "actor-1", "user", "fixture message", "zanzibarfixturetoken",],
    );

    writer.run(
      "INSERT INTO e2e_sessions (id, sender_actor_id, root_key) VALUES (?, ?, ?)",
      ["e2e-1", "actor-1", ROOT_KEY,],
    );

    writer.run(
      "INSERT INTO rag_documents (id, source_kind, source_id, content_hash, status, meta_json, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ["rag-1", "fixture", "src-1", "hash-1", "ready", META_JSON, 1, 2,],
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

describe("JSON database dump/restore", () => {
  test("round-trips triggers, FTS, BLOBs, JSON text, NULL, and FKs", async () => {
    const fixture = await prepareFixture();
    try {
      // Pre-dump sanity: the message insert fired the counter + FTS triggers.
      const check = new Database(fixture.livePath,);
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

        expect(
          check.query<{ message_id: string }, []>(
            "SELECT message_id FROM messages_fts WHERE messages_fts MATCH 'zanzibarfixturetoken'",
          ).get()?.message_id,
        ).toBe("msg-1",);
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
      const manifest = JSON.parse(readFileSync(dumped.manifestPath, "utf8",),) as JsonDumpManifest;
      expect(manifest.compression,).toBe("gzip",);
      expect(manifest.createdAt,).toBe("2026-12-30T00:00:00.000Z",);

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

        // FTS rows and coupled rowids survived.
        expect(
          restored.query<{ message_id: string }, []>(
            "SELECT message_id FROM messages_fts WHERE messages_fts MATCH 'zanzibarfixturetoken'",
          ).get()?.message_id,
        ).toBe("msg-1",);

        // BLOB bytes round-trip exactly.
        const blobRow = restored.query<{ root_key: Uint8Array }, []>(
          "SELECT root_key FROM e2e_sessions WHERE id = 'e2e-1'",
        ).get();

        expect(blobRow?.root_key,).toBeInstanceOf(Uint8Array,);
        expect(Array.from(blobRow?.root_key ?? [],),).toEqual(Array.from(ROOT_KEY,),);

        // TEXT *_json payload stays an exact string.
        expect(
          restored.query<{ meta_json: string }, []>(
            "SELECT meta_json FROM rag_documents WHERE id = 'rag-1'",
          ).get()?.meta_json,
        ).toBe(META_JSON,);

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
          "INSERT INTO messages (id, chat_id, actor_id, role, content, content_plaintext) VALUES (?, ?, ?, ?, ?, ?)",
          ["msg-2", "chat-1", "actor-1", "user", "second message", "quuxfixturetoken",],
        );

        expect(
          writable.query<{ visible_message_count: number }, []>(
            "SELECT visible_message_count FROM chats WHERE id = 'chat-1'",
          ).get()?.visible_message_count,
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
      try {
        fixture.live.close();
      } catch {
        // Closed by restore.
      }

      rmSync(fixture.dir, { recursive: true, force: true, },);
    }
  });

  test("dumps an uncompressed bundle and restores it", async () => {
    const fixture = await prepareFixture();
    try {
      const dumpHandle = new Database(fixture.livePath,);
      const dumped = await dumpDatabaseToJson({ sqlite: dumpHandle, outDir: fixture.dumpDir, },).finally(() =>
        dumpHandle.close()
      );

      const manifest = JSON.parse(readFileSync(dumped.manifestPath, "utf8",),) as JsonDumpManifest;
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
        expect(restored.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM messages",).get()?.count,).toBe(1,);
        expect(
          restored.query<{ message_id: string }, []>(
            "SELECT message_id FROM messages_fts WHERE messages_fts MATCH 'zanzibarfixturetoken'",
          ).get()?.message_id,
        ).toBe("msg-1",);
      } finally {
        restored.close();
      }
    } finally {
      try {
        fixture.live.close();
      } catch {
        // Closed by restore.
      }

      rmSync(fixture.dir, { recursive: true, force: true, },);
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
      try {
        fixture.live.close();
      } catch {
        // Already closed.
      }

      rmSync(fixture.dir, { recursive: true, force: true, },);
    }
  });
});

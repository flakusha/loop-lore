// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { expect, test, } from "bun:test";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import {
  currentSchemaVersion,
  dumpDatabaseJson,
  JsonDbDumpError,
  parseJsonDbDump,
  restoreJsonDbDump,
  serializeJsonDbDump,
  validateJsonDbDump,
} from "./json-dump";

const ROOT_KEY = new Uint8Array([0, 1, 2, 255,],);
const CHAIN_KEY = new Uint8Array([9, 8, 7,],);
const MEMORY_VECTOR = new Uint8Array([4, 5, 6, 7,],);
const RAG_VECTOR = new Uint8Array([10, 20, 30,],);

/** Seed representative rows for counters, BLOBs, lore and RAG FTS. */
function seedSource(source: TestDb,): void {
  source.sqlite.query(
    "INSERT INTO users (id, username, display_name, role, status, settings) VALUES (?, ?, ?, ?, ?, ?)",
  ).run("user-1", "alice", "Alice", "user", "active", "{}",);

  source.sqlite.query(
    "INSERT INTO actors (id, actor_type, display_name, user_id, agent_type, settings) VALUES (?, ?, ?, ?, ?, ?)",
  ).run("actor-1", "character", "Alice", "user-1", "ai", "{}",);

  source.sqlite.query(
    "INSERT INTO chats (id, name, type, mode, created_by) VALUES (?, ?, ?, ?, ?)",
  ).run("chat-1", "Tide Chat", "direct", "direct", "user-1",);

  source.sqlite.query(
    "INSERT INTO chat_participants (chat_id, actor_id, role_in_chat) VALUES (?, ?, ?)",
  ).run("chat-1", "actor-1", "member",);

  const insertMessage = source.sqlite.query(
    "INSERT INTO messages (id, chat_id, actor_id, role, content, content_plaintext, visibility, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );

  insertMessage.run(
    "msg-visible",
    "chat-1",
    "actor-1",
    "user",
    "Hello tide",
    "Hello tide",
    "visible",
    "2026-01-01T00:00:01.000Z",
  );

  insertMessage.run(
    "msg-hidden",
    "chat-1",
    "actor-1",
    "assistant",
    "Hidden tide",
    "Hidden tide",
    "hidden_by_user",
    "2026-01-01T00:00:02.000Z",
  );

  source.sqlite.query(
    "INSERT INTO actor_memories (id, actor_id, content) VALUES (?, ?, ?)",
  ).run("mem-1", "actor-1", "Tide memory",);

  source.sqlite.query(
    "INSERT INTO memory_embeddings (memory_id, vector_blob, created_at) VALUES (?, ?, ?)",
  ).run("mem-1", MEMORY_VECTOR, 1700000000000,);

  source.sqlite.query(
    "INSERT INTO actor_lore_entries (id, actor_id, content, keys) VALUES (?, ?, ?, ?)",
  ).run("lore-1", "actor-1", "Tide lore", "tide",);

  source.sqlite.query(
    "INSERT INTO rag_documents (id, source_kind, source_id, content_hash, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run("doc-1", "message", "msg-visible", "doc-hash", "ready", 1700000000000, 1700000000000,);

  source.sqlite.query(
    "INSERT INTO rag_chunks (id, document_id, chunk_index, content, content_hash, token_estimate, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run("chunk-1", "doc-1", 0, "Tide chunk text", "chunk-hash", 3, 1700000000000,);

  source.sqlite.query(
    "INSERT INTO rag_chunk_embeddings (chunk_id, model, dimensions, vector_blob, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run("chunk-1", "test-model", 4, RAG_VECTOR, 1700000000000,);

  source.sqlite.query(
    "INSERT INTO e2e_sessions (id, sender_actor_id, root_key, sending_chain_key) VALUES (?, ?, ?, ?)",
  ).run("e2e-1", "actor-1", ROOT_KEY, CHAIN_KEY,);
}

test("round-trips representative rows through dump, validation and restore", async () => {
  const source = await createTestDb();
  const target = await createTestDb();
  try {
    seedSource(source,);

    const sourceChat = source.sqlite.query(
      "SELECT visible_message_count FROM chats WHERE id = ?",
    ).get("chat-1",) as { visible_message_count: number };

    expect(sourceChat.visible_message_count,).toBe(1,);

    const dump = dumpDatabaseJson(source.sqlite,);
    validateJsonDbDump(dump,);
    expect(dump.schemaVersion,).toBe(currentSchemaVersion(),);
    expect(dump.tables.messages?.rowCount,).toBe(2,);
    expect(dump.tables.messages?.rows[0]?.id,).toBe("msg-visible",);
    expect(dump.tables.e2e_sessions?.rows[0]?.root_key,).toEqual({
      $blob: Buffer.from(ROOT_KEY,).toString("base64",),
    },);

    expect(() => validateJsonDbDump({ ...dump, schemaVersion: "000_stale", },)).toThrow(JsonDbDumpError,);

    const parsed = parseJsonDbDump(serializeJsonDbDump(dump,),);
    expect(parsed,).toEqual(dump,);

    restoreJsonDbDump(target.sqlite, parsed,);

    const counts = target.sqlite.query(
      `SELECT
        (SELECT COUNT(*) FROM users) AS users,
        (SELECT COUNT(*) FROM actors) AS actors,
        (SELECT COUNT(*) FROM chats) AS chats,
        (SELECT COUNT(*) FROM chat_participants) AS chat_participants,
        (SELECT COUNT(*) FROM messages) AS messages,
        (SELECT COUNT(*) FROM actor_memories) AS actor_memories,
        (SELECT COUNT(*) FROM memory_embeddings) AS memory_embeddings,
        (SELECT COUNT(*) FROM actor_lore_entries) AS actor_lore_entries,
        (SELECT COUNT(*) FROM rag_documents) AS rag_documents,
        (SELECT COUNT(*) FROM rag_chunks) AS rag_chunks,
        (SELECT COUNT(*) FROM rag_chunk_embeddings) AS rag_chunk_embeddings,
        (SELECT COUNT(*) FROM e2e_sessions) AS e2e_sessions`,
    ).get();

    expect(counts,).toEqual({
      users: 1,
      actors: 1,
      chats: 1,
      chat_participants: 1,
      messages: 2,
      actor_memories: 1,
      memory_embeddings: 1,
      actor_lore_entries: 1,
      rag_documents: 1,
      rag_chunks: 1,
      rag_chunk_embeddings: 1,
      e2e_sessions: 1,
    },);

    const restoredMessages = target.sqlite.query(
      "SELECT id, content, visibility FROM messages ORDER BY id",
    ).all();

    expect(restoredMessages,).toEqual([
      { id: "msg-hidden", content: "Hidden tide", visibility: "hidden_by_user", },
      { id: "msg-visible", content: "Hello tide", visibility: "visible", },
    ],);

    const restoredChat = target.sqlite.query(
      "SELECT visible_message_count FROM chats WHERE id = ?",
    ).get("chat-1",) as { visible_message_count: number };

    expect(restoredChat.visible_message_count,).toBe(1,);
    const restoredParticipant = target.sqlite.query(
      "SELECT unread_count FROM chat_participants WHERE chat_id = ? AND actor_id = ?",
    ).get("chat-1", "actor-1",) as { unread_count: number };

    expect(restoredParticipant.unread_count,).toBe(1,);

    const restoredE2e = target.sqlite.query(
      "SELECT root_key, sending_chain_key FROM e2e_sessions WHERE id = ?",
    ).get("e2e-1",) as { root_key: Uint8Array; sending_chain_key: Uint8Array };

    expect(Array.from(restoredE2e.root_key,),).toEqual(Array.from(ROOT_KEY,),);
    expect(Array.from(restoredE2e.sending_chain_key,),).toEqual(Array.from(CHAIN_KEY,),);
    const restoredMemory = target.sqlite.query(
      "SELECT vector_blob FROM memory_embeddings WHERE memory_id = ?",
    ).get("mem-1",) as { vector_blob: Uint8Array };

    expect(Array.from(restoredMemory.vector_blob,),).toEqual(Array.from(MEMORY_VECTOR,),);
    const restoredRagVector = target.sqlite.query(
      "SELECT vector_blob FROM rag_chunk_embeddings WHERE chunk_id = ?",
    ).get("chunk-1",) as { vector_blob: Uint8Array };

    expect(Array.from(restoredRagVector.vector_blob,),).toEqual(Array.from(RAG_VECTOR,),);

    expect(target.sqlite.query("PRAGMA foreign_key_check",).all(),).toEqual([],);
    const foreignKeys = target.sqlite.query("PRAGMA foreign_keys",).get() as { foreign_keys: number };
    expect(foreignKeys.foreign_keys,).toBe(1,);

    const messageHits = target.sqlite.query(
      "SELECT message_id FROM messages_fts WHERE messages_fts MATCH ?",
    ).all("tide",) as Array<{ message_id: string }>;

    expect(messageHits.map((row,) => row.message_id).sort(),).toEqual(["msg-hidden", "msg-visible",],);
    const memoryHits = target.sqlite.query(
      "SELECT memory_id FROM memories_fts WHERE memories_fts MATCH ?",
    ).all("tide",) as Array<{ memory_id: string }>;

    expect(memoryHits.map((row,) => row.memory_id),).toEqual(["mem-1",],);
    const loreHits = target.sqlite.query(
      "SELECT entry_id FROM lore_fts WHERE lore_fts MATCH ?",
    ).all("tide",) as Array<{ entry_id: string }>;

    expect(loreHits.map((row,) => row.entry_id),).toEqual(["lore-1",],);
    const ragHits = target.sqlite.query(
      "SELECT chunk_id FROM rag_chunks_fts WHERE rag_chunks_fts MATCH ?",
    ).all("tide",) as Array<{ chunk_id: string }>;

    expect(ragHits.map((row,) => row.chunk_id),).toEqual(["chunk-1",],);

    target.sqlite.query(
      "INSERT INTO messages (id, chat_id, actor_id, role, content, content_plaintext, visibility) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run("msg-after", "chat-1", "actor-1", "user", "After restore", "After restore", "visible",);

    const chatAfter = target.sqlite.query(
      "SELECT visible_message_count FROM chats WHERE id = ?",
    ).get("chat-1",) as { visible_message_count: number };

    expect(chatAfter.visible_message_count,).toBe(2,);
    const afterHits = target.sqlite.query(
      "SELECT message_id FROM messages_fts WHERE messages_fts MATCH ?",
    ).all("restore",) as Array<{ message_id: string }>;

    expect(afterHits.map((row,) => row.message_id),).toEqual(["msg-after",],);
  } finally {
    await destroyTestDb(source,);
    await destroyTestDb(target,);
  }
});

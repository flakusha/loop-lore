// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterEach, describe, expect, setDefaultTimeout, test, } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { normalizeChatImport, } from "../../chat/import/normalizer";
import { ChatMode, ChatType, MessageRole, MessageVisibility, } from "../../db/enums";
import {
  extractOpenWebUiChats,
  extractOpenWebUiChatsFromSnapshot,
  readOpenWebUiChats,
} from "./index";

setDefaultTimeout(30_000,);

function makeTmpRoot(): string {
  const base = path.join(process.cwd(), ".tmp", "openwebui-import-tests",);
  fs.mkdirSync(base, { recursive: true, },);
  return fs.mkdtempSync(path.join(base, "case-",),);
}

function makeNormalizedFixtureDb(dbPath: string,): Database {
  const db = new Database(dbPath,);
  db.exec(`
    CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL);
    INSERT INTO alembic_version (version_num) VALUES ('3b7e1c9a5f20');

    CREATE TABLE chat (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      title TEXT,
      chat TEXT,
      meta TEXT,
      folder_id TEXT,
      current_message_id TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );

    -- c1: branching; active leaf is m4 (not the latest leaf m6)
    INSERT INTO chat (id, user_id, title, chat, current_message_id, created_at, updated_at)
    VALUES (
      'c1',
      'user-1',
      'First chat',
      '{"id":"c1","title":"First chat","models":["llama3"],"params":{"system":"hi"},"tags":[]}',
      'm4',
      1710000000,
      1710000400
    );

    -- c2: simple 2-message chat
    INSERT INTO chat (id, user_id, title, chat, current_message_id, created_at, updated_at)
    VALUES (
      'c2',
      'user-1',
      'Second chat',
      '{"id":"c2","title":"Second chat","models":["llama3"],"params":{},"tags":[]}',
      'm2b',
      1710001000,
      1710001001
    );

    CREATE TABLE chat_message (
      id TEXT PRIMARY KEY,
      chat_id TEXT,
      role TEXT,
      parent_id TEXT,
      content TEXT,
      output TEXT,
      model_id TEXT,
      created_at INTEGER
    );

    -- c1 main active path: m1 -> m2 -> m3 -> m4 (active leaf)
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m1', 'c1', 'user', NULL, '"hello root"', NULL, NULL, 1710000000);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m2', 'c1', 'assistant', 'm1', '"branch answer"', NULL, 'llama3', 1710000200);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m3', 'c1', 'user', 'm2', '"follow up"', NULL, NULL, 1710000300);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m4', 'c1', 'assistant', 'm3', '"active leaf reply"', NULL, 'llama3', 1710000400);

    -- c1 alternate branch off m1: m5 -> m6 (later timestamps, NOT active)
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m5', 'c1', 'assistant', 'm1', '"alt answer"', NULL, 'other-model', 1710000250);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m6', 'c1', 'user', 'm5', '"alt leaf"', NULL, NULL, 1710000350);

    -- c1 empty-role row should be skipped if it ever lands on selected path; keep off-path as noise.
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m7', 'c1', '', 'm3', '"should be ignored"', NULL, NULL, 1710000450);

    -- c2 simple
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m1b', 'c2', 'user', NULL, '"solo question"', NULL, NULL, 1710001000);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m2b', 'c2', 'assistant', 'm1b', '"solo answer"', NULL, 'llama3', 1710001001);
  `,);

  return db;
}

function makeLegacyBlobFixtureDb(dbPath: string,): Database {
  const db = new Database(dbPath,);
  db.exec(`
    CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL);
    INSERT INTO alembic_version (version_num) VALUES ('old_version');
    CREATE TABLE chat (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      title TEXT,
      chat TEXT,
      current_message_id TEXT
    );
    INSERT INTO chat (id, user_id, title, chat, current_message_id)
    VALUES (
      'legacy-1',
      'user-1',
      'Legacy chat',
      '{"history":{"messages":{"m1":{"id":"m1","role":"user","content":"hi","timestamp":1710000000},"m2":{"id":"m2","role":"assistant","content":"hello","parentId":"m1","timestamp":1710000001,"model":"llama3"}},"currentId":"m2"}}',
      'm2'
    );
  `,);

  return db;
}

function makeDualFormatFixtureDb(dbPath: string,): Database {
  const db = new Database(dbPath,);
  db.exec(`
    CREATE TABLE chat (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      title TEXT,
      chat TEXT,
      current_message_id TEXT
    );
    INSERT INTO chat (id, user_id, title, chat, current_message_id)
    VALUES (
      'chat-dual',
      'user-1',
      'Dual chat',
      '{"history":{"messages":{"blob-1":{"id":"blob-1","role":"user","content":"from blob","timestamp":1710000000},"blob-2":{"id":"blob-2","role":"assistant","content":"blob answer","parentId":"blob-1","timestamp":1710000001}},"currentId":"blob-2"}}',
      'row-2'
    );

    CREATE TABLE chat_message (
      id TEXT PRIMARY KEY,
      chat_id TEXT,
      role TEXT,
      parent_id TEXT,
      content TEXT,
      output TEXT,
      model_id TEXT,
      created_at INTEGER
    );
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('row-1', 'chat-dual', 'user', NULL, '"from rows"', NULL, NULL, 1710000000);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('row-2', 'chat-dual', 'assistant', 'row-1', '"row answer"', NULL, 'llama3', 1710000001);
  `,);

  return db;
}

function makeEmptyRoleOnPathFixtureDb(dbPath: string,): Database {
  const db = new Database(dbPath,);
  db.exec(`
    CREATE TABLE chat (
      id TEXT PRIMARY KEY,
      title TEXT,
      chat TEXT,
      current_message_id TEXT
    );
    INSERT INTO chat (id, title, chat, current_message_id)
    VALUES ('c-empty', 'Empty role chat', '{}', 'm3');

    CREATE TABLE chat_message (
      id TEXT PRIMARY KEY,
      chat_id TEXT,
      role TEXT,
      parent_id TEXT,
      content TEXT,
      output TEXT,
      model_id TEXT,
      created_at INTEGER
    );
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m1', 'c-empty', 'user', NULL, '"hi"', NULL, NULL, 1710000000);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m2', 'c-empty', '', 'm1', '"mystery"', NULL, NULL, 1710000001);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m3', 'c-empty', 'assistant', 'm2', '"ok"', NULL, 'llama3', 1710000002);
  `,);

  return db;
}

describe("openwebui chat extractor", () => {
  let dir: string;

  afterEach(() => {
    if (dir) { fs.rmSync(dir, { recursive: true, force: true, },); }
  },);

  test("enumerates chats in deterministic source-id order and converts selected chat", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeNormalizedFixtureDb(dbPath,);
    db.close();

    const extracted = extractOpenWebUiChatsFromSnapshot(dbPath,);

    expect(extracted.warnings,).toEqual([],);
    expect(extracted.chats.map((c,) => c.name),).toEqual(["First chat", "Second chat",],);

    const selected = extractOpenWebUiChatsFromSnapshot(dbPath, { chatIds: ["c2",], },);
    expect(selected.chats.length,).toBe(1,);
    const chat = selected.chats[0];
    expect(chat,).toBeDefined();
    if (!chat) { return; }

    expect(chat.format,).toBe("openwebui",);
    expect(chat.name,).toBe("Second chat",);
    expect(chat.type,).toBe(ChatType.Direct,);
    expect(chat.mode,).toBe(ChatMode.Direct,);
    expect(chat.authorNote,).toBeNull();
    expect(chat.skipped,).toBe(0,);
    expect(chat.messages.length,).toBe(2,);
    expect(chat.messages[0],).toMatchObject({
      role: MessageRole.User,
      speaker: "User",
      isUser: true,
      content: "solo question",
      visibility: MessageVisibility.Visible,
      sourceId: "m1b",
      parentId: null,
      modelId: null,
    },);

    expect(chat.messages[1],).toMatchObject({
      role: MessageRole.Assistant,
      speaker: "llama3",
      isUser: false,
      content: "solo answer",
      visibility: MessageVisibility.Visible,
      sourceId: "m2b",
      parentId: "m1b",
      modelId: "llama3",
    },);

    expect(chat.messages[0]?.createdAt,).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,);
    expect(chat.messages[1]?.createdAt,).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,);

    const roundTrip = normalizeChatImport(JSON.stringify({
      chat: { id: "c2", name: chat.name, },
      messages: chat.messages.map((m,) => ({
        role: m.role,
        author: m.speaker,
        content: m.content,
        created_at: m.createdAt,
        source_id: m.sourceId,
        parent_id: m.parentId,
        model_id: m.modelId,
      })),
    },),);

    expect(roundTrip.ok,).toBe(true,);
  });

  test("selects active-leaf path from current_message_id ancestry (not latest leaf)", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeNormalizedFixtureDb(dbPath,);
    db.close();

    const extracted = extractOpenWebUiChatsFromSnapshot(dbPath, { chatIds: ["c1",], },);
    expect(extracted.chats.length,).toBe(1,);
    const chat = extracted.chats[0];
    if (!chat) { return; }

    // Active path is m1 -> m2 -> m3 -> m4. Alternate branch m5/m6 must not appear.
    expect(chat.messages.map((m,) => m.sourceId),).toEqual(["m1", "m2", "m3", "m4",],);
    expect(chat.messages.map((m,) => m.content),).toEqual([
      "hello root",
      "branch answer",
      "follow up",
      "active leaf reply",
    ],);

    expect(chat.messages.some((m,) => m.content === "alt answer" || m.content === "alt leaf"),).toBe(false,);
  });

  test("legacy embedded-history fixture imports same contract", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeLegacyBlobFixtureDb(dbPath,);
    db.close();

    const extracted = extractOpenWebUiChatsFromSnapshot(dbPath,);
    expect(extracted.warnings,).toEqual([],);
    expect(extracted.chats.length,).toBe(1,);
    const chat = extracted.chats[0];
    if (!chat) { return; }

    expect(chat.format,).toBe("openwebui",);
    expect(chat.name,).toBe("Legacy chat",);
    expect(chat.messages.map((m,) => m.sourceId),).toEqual(["m1", "m2",],);
    expect(chat.messages.map((m,) => m.content),).toEqual(["hi", "hello",],);
    expect(chat.messages[1]?.modelId,).toBe("llama3",);
    expect(chat.messages[1]?.parentId,).toBe("m1",);
    expect(chat.warnings.some((w,) => w.includes("legacy_blob",)),).toBe(true,);
    expect(chat.warnings.some((w,) => w.includes("source chat id: legacy-1",)),).toBe(true,);
  });

  test("dual-format prefers chat_message rows when present", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeDualFormatFixtureDb(dbPath,);
    db.close();

    const extracted = extractOpenWebUiChatsFromSnapshot(dbPath,);
    expect(extracted.chats.length,).toBe(1,);
    const chat = extracted.chats[0];
    if (!chat) { return; }

    expect(chat.messages.map((m,) => m.sourceId),).toEqual(["row-1", "row-2",],);
    expect(chat.messages.map((m,) => m.content),).toEqual(["from rows", "row answer",],);
    expect(chat.messages.some((m,) => m.content === "from blob" || m.content === "blob answer"),).toBe(false,);
    expect(chat.warnings.some((w,) => w.includes("chat_message",)),).toBe(true,);
  });

  test("deterministic rerun produces same bundle IDs/order", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeNormalizedFixtureDb(dbPath,);
    db.close();

    const a = extractOpenWebUiChatsFromSnapshot(dbPath,);
    const b = extractOpenWebUiChatsFromSnapshot(dbPath,);

    expect(JSON.stringify(a,),).toBe(JSON.stringify(b,),);
    expect(a.chats.map((c,) => c.messages.map((m,) => m.sourceId)),).toEqual(
      b.chats.map((c,) => c.messages.map((m,) => m.sourceId)),
    );
  });

  test("empty-role rows are skipped with warning", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeEmptyRoleOnPathFixtureDb(dbPath,);
    db.close();

    const extracted = extractOpenWebUiChatsFromSnapshot(dbPath,);
    expect(extracted.chats.length,).toBe(1,);
    const chat = extracted.chats[0];
    if (!chat) { return; }

    expect(chat.messages.map((m,) => m.content),).toEqual(["hi", "ok",],);
    expect(chat.skipped,).toBe(1,);
    expect(chat.warnings.some((w,) => w.includes("empty role",)),).toBe(true,);
  });

  test("readOpenWebUiChats snapshots source and returns manifest + cleanup", () => {
    dir = makeTmpRoot();
    const sourceRoot = path.join(dir, "source",);
    fs.mkdirSync(sourceRoot, { recursive: true, },);
    const dbPath = path.join(sourceRoot, "webui.db",);
    const db = makeNormalizedFixtureDb(dbPath,);
    db.close();

    const result = readOpenWebUiChats(sourceRoot,);
    try {
      expect(result.chats.length,).toBe(2,);
      expect(result.manifest.features.normalized_chat_message,).toBe(true,);
      expect(result.manifest.features.chat_blob_history,).toBe(false,);
      expect(result.snapshotPath,).not.toBe(path.join(sourceRoot, "webui.db",),);
      expect(fs.existsSync(result.snapshotPath,),).toBe(true,);
    } finally {
      result.cleanup();
    }

    expect(fs.existsSync(result.snapshotPath,),).toBe(false,);
  });

  test("extractOpenWebUiChats reads from an already-open read-only db", () => {
    dir = makeTmpRoot();
    const sourceRoot = path.join(dir, "source",);
    fs.mkdirSync(sourceRoot, { recursive: true, },);
    const dbPath = path.join(sourceRoot, "webui.db",);
    const db = makeNormalizedFixtureDb(dbPath,);
    db.close();

    const ro = new Database(dbPath, { readonly: true, },);
    try {
      const extracted = extractOpenWebUiChats(ro, { chatIds: ["c1",], },);
      expect(extracted.chats.length,).toBe(1,);
      expect(extracted.chats[0]?.messages.map((m,) => m.sourceId),).toEqual(["m1", "m2", "m3", "m4",],);
    } finally {
      ro.close();
    }
  });

  test("array, object and plain-text message contents normalize", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeArrayContentFixtureDb(dbPath,);
    db.close();

    const extracted = extractOpenWebUiChatsFromSnapshot(dbPath,);
    expect(extracted.chats.length,).toBe(1,);
    const chat = extracted.chats[0];
    if (!chat) { return; }

    expect(chat.messages.map((m,) => m.content),).toEqual([
      "Hello worldplain",
      "object reply",
      "system note",
      "plain legacy text",
    ],);

    expect(chat.messages.map((m,) => m.role),).toEqual([
      MessageRole.User,
      MessageRole.Assistant,
      MessageRole.System,
      MessageRole.Assistant,
    ],);
  });

  test("array-form blob without current id imports in chronological order", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeMissingCurrentFixtureDb(dbPath,);
    db.close();

    const extracted = extractOpenWebUiChatsFromSnapshot(dbPath, { chatIds: ["flat-1",], },);
    const chat = extracted.chats[0];
    if (!chat) { return; }

    expect(chat.messages.map((m,) => m.sourceId),).toEqual(["f1", "f2", "f3",],);
    expect(chat.messages.map((m,) => m.content),).toEqual(["first", "second", "third",],);
    expect(chat.warnings.some((w,) => w.includes("chronological order",)),).toBe(true,);
  });

  test("blob without current id picks latest assistant/user leaf", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeMissingCurrentFixtureDb(dbPath,);
    db.close();

    const extracted = extractOpenWebUiChatsFromSnapshot(dbPath, { chatIds: ["branch-1",], },);
    const chat = extracted.chats[0];
    if (!chat) { return; }

    expect(chat.messages.map((m,) => m.sourceId),).toEqual(["b1", "b3",],);
    expect(chat.messages.map((m,) => m.content),).toEqual(["root", "new branch",],);
    expect(chat.warnings.some((w,) => w.includes("active leaf",)),).toBe(true,);
  });
});

/** Normalized-schema fixture whose contents exercise every readMessageContent shape. */
function makeArrayContentFixtureDb(dbPath: string,): Database {
  const db = new Database(dbPath,);
  db.exec(`
    CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL);
    INSERT INTO alembic_version (version_num) VALUES ('3b7e1c9a5f20');

    CREATE TABLE chat (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      title TEXT,
      chat TEXT,
      meta TEXT,
      folder_id TEXT,
      current_message_id TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );
    INSERT INTO chat (id, user_id, title, chat, current_message_id, created_at, updated_at)
    VALUES ('c9', 'user-1', 'Array chat', '{"id":"c9","title":"Array chat","models":["llama3"],"params":{},"tags":[]}', 'm7', 1710010000, 1710010006);

    CREATE TABLE chat_message (
      id TEXT PRIMARY KEY,
      chat_id TEXT,
      role TEXT,
      parent_id TEXT,
      content TEXT,
      output TEXT,
      model_id TEXT,
      created_at INTEGER
    );
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m1', 'c9', 'user', NULL, '[{"type":"text","text":"Hello "},{"type":"text","content":"world"},"plain",{"type":"reasoning","thinking":"x"},{"type":"text"},42]', NULL, NULL, 1710010000);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m2', 'c9', 'assistant', 'm1', '{"type":"message","content":"object reply"}', NULL, 'llama3', 1710010001);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m3', 'c9', 'system', 'm2', '"system note"', NULL, NULL, 1710010002);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m4', 'c9', 'assistant', 'm3', 'plain legacy text', NULL, 'llama3', 1710010003);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m5', 'c9', 'assistant', 'm4', '[{"type":"reasoning","thinking":"x"}]', NULL, 'llama3', 1710010004);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m6', 'c9', 'assistant', 'm5', '{"type":"image"}', NULL, 'llama3', 1710010005);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m7', 'c9', 'tool', 'm6', '"tool output"', NULL, NULL, 1710010006);
  `,);

  return db;
}

/** Legacy-blob fixture with no current pointers: flat array chat and branched history chat. */
function makeMissingCurrentFixtureDb(dbPath: string,): Database {
  const db = new Database(dbPath,);
  db.exec(`
    CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL);
    INSERT INTO alembic_version (version_num) VALUES ('old_version');
    CREATE TABLE chat (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      title TEXT,
      chat TEXT,
      current_message_id TEXT
    );
    INSERT INTO chat (id, user_id, title, chat, current_message_id)
    VALUES (
      'flat-1',
      'user-1',
      'Flat chat',
      '{"messages":[{"id":"f2","role":"assistant","content":"second","timestamp":1710000002},{"id":"f1","role":"user","content":"first","timestamp":1710000001},{"id":"f3","role":"assistant","content":"third"}]}',
      NULL
    );
    INSERT INTO chat (id, user_id, title, chat, current_message_id)
    VALUES (
      'branch-1',
      'user-1',
      'Branch chat',
      '{"history":{"messages":{"b1":{"id":"b1","role":"user","content":"root","timestamp":1710000001},"b2":{"id":"b2","role":"assistant","content":"old branch","parentId":"b1","timestamp":1710000002},"b3":{"id":"b3","role":"assistant","content":"new branch","parentId":"b1","timestamp":1710000003},"junk":42,"":{"id":"","role":"user","content":"blank"}}}}',
      NULL
    );
  `,);

  return db;
}

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterEach, describe, expect, test, } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import type { ImportedChat, } from "../../chat/import/types";
import type { Config, } from "../../config/schema";
import { importChat, } from "../../routes/chats/import-service";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { attachmentAssets, } from "./attachment-assets";
import { decodeDataImageUrl, relinkOpenWebUiAttachments, } from "./attachment-extractor";
import { attachmentSupport, } from "./attachment-support";

const PNG_1X1 = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000a49444154789c63000100000500010d0a2db400000000" +
    "49454e44ae426082",
  "hex",
);

const testConfig = {
  assistant: { enabled: false, },
  encryption: { compressThreshold: 1024, compressAlgorithm: "gzip", },
  generation: { providers: { openaiCompatible: [], }, defaultProvider: null, },
  nsfw: { allowNsfw: true, nsfwMinAge: 18, },
} as unknown as Config;

const tmpRoots: string[] = [];

function makeTmpDir(prefix: string,): string {
  const root = path.join(process.cwd(), ".tmp",);
  fs.mkdirSync(root, { recursive: true, },);
  const dir = fs.mkdtempSync(path.join(root, prefix,),);
  tmpRoots.push(dir,);
  return dir;
}

afterEach(() => {
  for (const dir of tmpRoots.splice(0,)) {
    fs.rmSync(dir, { recursive: true, force: true, },);
  }
},);

function makeSourceDb(dir: string,): string {
  const dbPath = path.join(dir, "webui.db",);
  const db = new Database(dbPath,);
  db.exec(`
    CREATE TABLE file (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      filename TEXT,
      meta TEXT,
      created_at INTEGER,
      hash TEXT,
      data TEXT,
      updated_at INTEGER,
      path TEXT
    );
    CREATE TABLE chat_file (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      chat_id TEXT,
      file_id TEXT,
      message_id TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );
    CREATE TABLE chat_message (
      id TEXT PRIMARY KEY,
      chat_id TEXT,
      role TEXT,
      content TEXT,
      files TEXT
    );
  `,);

  db.close(false,);
  return dbPath;
}

function insertSourceFile(dbPath: string, row: {
  id: string;
  filename: string;
  path: string;
  meta?: string;
  hash?: string;
},): void {
  const db = new Database(dbPath,);
  db.prepare(
    "INSERT INTO file (id, user_id, filename, meta, created_at, hash, data, updated_at, path) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(row.id, "u1", row.filename, row.meta ?? null, 1, row.hash ?? null, "{}", 1, row.path,);

  db.close(false,);
}

function insertChatFile(dbPath: string, row: {
  id: string;
  chatId: string;
  fileId: string;
  messageId: string | null;
},): void {
  const db = new Database(dbPath,);
  db.prepare(
    "INSERT INTO chat_file (id, user_id, chat_id, file_id, message_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(row.id, "u1", row.chatId, row.fileId, row.messageId, 1, 1,);

  db.close(false,);
}

function insertSourceMessage(dbPath: string, row: {
  id: string;
  chatId: string;
  content: string | null;
  files: string | null;
},): void {
  const db = new Database(dbPath,);
  db.prepare("INSERT INTO chat_message (id, chat_id, role, content, files) VALUES (?, ?, ?, ?, ?)",).run(
    row.id,
    row.chatId,
    "user",
    row.content,
    row.files,
  );

  db.close(false,);
}

async function importOneUserChat(
  database: Parameters<typeof importChat>[0]["database"],
  sourceMessageId: string,
  content: string,
) {
  const db = database as unknown as import("kysely").Kysely<import("../../db/schema").DB>;
  await insertUsers(database as never, "u1", "User One", { id: "user-1", email: "u1@example.test", },);
  await db.insertInto("actors",).values({
    id: "user-1",
    actor_type: "human",
    display_name: "User One",
    user_id: "user-1",
    owner_id: "user-1",
    agent_type: "human",
  } as never,).execute();

  const imported: ImportedChat = {
    format: "openwebui",
    name: "Imported OWUI",
    type: "direct",
    mode: "story",
    authorNote: null,
    messages: [
      {
        role: "assistant" as never,
        speaker: "Assistant",
        isUser: false,
        content,
        createdAt: "2026-01-01 00:00:00",
        visibility: "visible" as never,
        sourceId: sourceMessageId,
      },
    ],
    skipped: 0,
    warnings: [],
  };

  const result = await importChat({ database: database as never, config: testConfig, userId: "user-1", imported, },);
  return result;
}

describe("relinkOpenWebUiAttachments", () => {
  test("imports upload image and links it when chat_file.message_id matches", async () => {
    const sourceRoot = makeTmpDir("owui-src-",);
    const uploadDir = makeTmpDir("owui-upload-",);
    const dbDir = makeTmpDir("owui-db-",);
    fs.mkdirSync(path.join(sourceRoot, "uploads",), { recursive: true, },);
    fs.writeFileSync(path.join(sourceRoot, "uploads", "abc_pic.png",), PNG_1X1,);
    const snapshotPath = makeSourceDb(dbDir,);
    insertSourceFile(snapshotPath, {
      id: "file-1",
      filename: "abc_pic.png",
      path: "uploads/abc_pic.png",
      meta: JSON.stringify({ content_type: "image/png", name: "pic.png", size: PNG_1X1.length, },),
      hash: "hash-file-1",
    },);

    insertChatFile(snapshotPath, { id: "cf-1", chatId: "chat-src-1", fileId: "file-1", messageId: "owui-msg-1", },);

    const { db, } = await createTestDb();
    const result = await importOneUserChat(db as never, "owui-msg-1", "hello",);

    const relink = await relinkOpenWebUiAttachments({
      database: db as never,
      config: testConfig,
      uploadDir,
      userId: "user-1",
      chatId: result.chatId,
      sourceRoot,
      snapshotPath,
      sourceChatId: "chat-src-1",
      messageIdBySourceId: result.sourceMessageIdToMessageId,
    },);

    expect(relink.importedAssets,).toBe(1,);
    expect(relink.linkedAttachments,).toBe(1,);
    expect(relink.skipped,).toBe(0,);

    const assets = await db.selectFrom("assets",).selectAll().execute();
    expect(assets.length,).toBe(1,);
    expect(assets[0]?.owner_id,).toBe("user-1",);
    expect(assets[0]?.mime_type,).toBe("image/png",);

    const links = await db.selectFrom("asset_links",).selectAll().execute();
    expect(links.length,).toBe(1,);
    const mappedId = result.sourceMessageIdToMessageId["owui-msg-1"];
    expect(mappedId,).toBeString();
    if (!mappedId) { throw new Error("missing mapped message id",); }
    expect(links[0]?.entity_type,).toBe("message",);
    expect(links[0]?.entity_id,).toBe(mappedId,);

    const tags = await db.selectFrom("asset_tags",).selectAll().where("source", "=", "openwebui",).execute();
    expect(tags.length,).toBeGreaterThan(0,);
  });

  test("inline base64 image becomes asset+attachment and is removed from message content", async () => {
    const sourceRoot = makeTmpDir("owui-src-",);
    const uploadDir = makeTmpDir("owui-upload-",);
    const dbDir = makeTmpDir("owui-db-",);
    const snapshotPath = makeSourceDb(dbDir,);
    const dataUrl = `data:image/png;base64,${PNG_1X1.toString("base64",)}`;
    insertSourceMessage(snapshotPath, {
      id: "owui-msg-2",
      chatId: "chat-src-2",
      content: `look ${dataUrl}`,
      files: JSON.stringify([{ type: "image", url: dataUrl, },],),
    },);

    const { db, } = await createTestDb();
    const result = await importOneUserChat(db as never, "owui-msg-2", `look ${dataUrl}`,);

    const relink = await relinkOpenWebUiAttachments({
      database: db as never,
      config: testConfig,
      uploadDir,
      userId: "user-1",
      chatId: result.chatId,
      sourceRoot,
      snapshotPath,
      sourceChatId: "chat-src-2",
      messageIdBySourceId: result.sourceMessageIdToMessageId,
    },);

    expect(relink.importedAssets,).toBe(1,);
    expect(relink.linkedAttachments,).toBe(1,);
    expect(relink.skipped,).toBe(0,);

    const msgId = result.sourceMessageIdToMessageId["owui-msg-2"];
    if (!msgId) { throw new Error("missing mapped message id",); }
    const msg = await db.selectFrom("messages",).selectAll().where("id", "=", msgId,)
      .executeTakeFirstOrThrow();

    const content = String(msg.content_plaintext ?? msg.content ?? "",);
    expect(content,).not.toContain("data:image/png;base64",);
    expect(content,).not.toContain(PNG_1X1.toString("base64",),);

    const attachments = JSON.parse(String(msg.attachments ?? "[]",),) as Array<{ assetId: string }>;
    expect(attachments.length,).toBe(1,);
    expect(typeof attachments[0]?.assetId,).toBe("string",);
  });

  test("duplicate rerun does not duplicate assets", async () => {
    const sourceRoot = makeTmpDir("owui-src-",);
    const uploadDir = makeTmpDir("owui-upload-",);
    const dbDir = makeTmpDir("owui-db-",);
    fs.mkdirSync(path.join(sourceRoot, "uploads",), { recursive: true, },);
    fs.writeFileSync(path.join(sourceRoot, "uploads", "dup.png",), PNG_1X1,);
    const snapshotPath = makeSourceDb(dbDir,);
    insertSourceFile(snapshotPath, {
      id: "file-dup",
      filename: "dup.png",
      path: "uploads/dup.png",
      meta: JSON.stringify({ content_type: "image/png", name: "dup.png", size: PNG_1X1.length, },),
      hash: "hash-dup",
    },);

    insertChatFile(snapshotPath, {
      id: "cf-dup",
      chatId: "chat-src-dup",
      fileId: "file-dup",
      messageId: "owui-msg-dup",
    },);

    const { db, } = await createTestDb();
    const result = await importOneUserChat(db as never, "owui-msg-dup", "hello",);

    const params = {
      database: db as never,
      config: testConfig,
      uploadDir,
      userId: "user-1",
      chatId: result.chatId,
      sourceRoot,
      snapshotPath,
      sourceChatId: "chat-src-dup",
      messageIdBySourceId: result.sourceMessageIdToMessageId,
    };

    const first = await relinkOpenWebUiAttachments(params,);
    const second = await relinkOpenWebUiAttachments(params,);

    expect(first.importedAssets,).toBe(1,);
    expect(second.importedAssets,).toBe(0,);

    const assets = await db.selectFrom("assets",).selectAll().execute();
    expect(assets.length,).toBe(1,);
  });

  test("malformed/oversized/non-image inline data is skipped with warning; traversal blocked", async () => {
    const sourceRoot = makeTmpDir("owui-src-",);
    const uploadDir = makeTmpDir("owui-upload-",);
    const dbDir = makeTmpDir("owui-db-",);
    fs.mkdirSync(path.join(sourceRoot, "uploads",), { recursive: true, },);
    // A file that exists outside source root (in sibling dir) to prove traversal is blocked.
    const outside = makeTmpDir("owui-outside-",);
    fs.writeFileSync(path.join(outside, "secret.png",), PNG_1X1,);

    const snapshotPath = makeSourceDb(dbDir,);
    // path traversal attempt
    insertSourceFile(snapshotPath, {
      id: "file-trav",
      filename: "secret.png",
      path: `../${path.basename(outside,)}/secret.png`,
      meta: JSON.stringify({ content_type: "image/png", name: "secret.png", },),
      hash: "hash-trav",
    },);

    insertChatFile(snapshotPath, {
      id: "cf-trav",
      chatId: "chat-src-bad",
      fileId: "file-trav",
      messageId: "owui-msg-bad",
    },);

    // inline bad payloads
    const oversized = `data:image/png;base64,${"A".repeat(15 * 1024 * 1024,)}`; // decoded > 10MB cap
    const malformed = "data:image/png;base64,%%%notbase64%%%";
    const nonImage = "data:text/plain;base64,SGVsbG8=";
    insertSourceMessage(snapshotPath, {
      id: "owui-msg-bad",
      chatId: "chat-src-bad",
      content: `bad ${malformed} ${nonImage}`,
      files: JSON.stringify([{ type: "image", url: oversized, }, { type: "image", url: malformed, },],),
    },);

    const { db, } = await createTestDb();
    const result = await importOneUserChat(db as never, "owui-msg-bad", `bad ${malformed} ${nonImage}`,);

    const relink = await relinkOpenWebUiAttachments({
      database: db as never,
      config: testConfig,
      uploadDir,
      userId: "user-1",
      chatId: result.chatId,
      sourceRoot,
      snapshotPath,
      sourceChatId: "chat-src-bad",
      messageIdBySourceId: result.sourceMessageIdToMessageId,
    },);

    expect(relink.importedAssets,).toBe(0,);
    expect(relink.linkedAttachments,).toBe(0,);
    expect(relink.skipped,).toBeGreaterThan(0,);
    expect(relink.warnings.some((w,) => w.includes("blocked",) || w.includes("outside source root",)),).toBe(true,);
    expect(relink.warnings.some((w,) => w.includes("skipped",)),).toBe(true,);
    // No base64 payload leaked in warnings.
    expect(relink.warnings.join("\n",),).not.toContain("A".repeat(128,),);

    const assets = await db.selectFrom("assets",).selectAll().execute();
    expect(assets.length,).toBe(0,);
  });
});

describe("decodeDataImageUrl", () => {
  test("rejects malformed/non-image/oversized payloads", () => {
    expect(decodeDataImageUrl("data:text/plain;base64,SGVsbG8=", 1024,).ok,).toBe(false,);
    expect(decodeDataImageUrl("data:image/png;base64,%%%", 1024,).ok,).toBe(false,);
    const oversized = `data:image/png;base64,${"A".repeat(2048,)}`;
    expect(decodeDataImageUrl(oversized, 64,).ok,).toBe(false,);
  });

  test("decodes a valid png data url", () => {
    const dataUrl = `data:image/png;base64,${PNG_1X1.toString("base64",)}`;
    const res = decodeDataImageUrl(dataUrl, 1024 * 1024,);
    expect(res.ok,).toBe(true,);
    if (res.ok) {
      expect(res.value.mime,).toBe("image/png",);
      expect(res.value.bytes.length,).toBe(PNG_1X1.length,);
    }
  });
});

describe("attachment split modules", () => {
  test("support and asset bundles keep their helpers wired", () => {
    expect(attachmentSupport.MAX_UPLOAD_BYTES,).toBe(20 * 1024 * 1024,);
    expect(attachmentSupport.sniffImageMime(PNG_1X1, "image/png",),).toBe("image/png",);
    expect(typeof attachmentAssets.createImageAsset,).toBe("function",);
    expect(typeof attachmentAssets.attachAssetsToMessage,).toBe("function",);
    expect(typeof attachmentAssets.updateMessageContent,).toBe("function",);
  });
});

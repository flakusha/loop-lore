// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterEach, describe, expect, setDefaultTimeout, test, } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  extractOpenWebUiFoldersAndTags,
  extractOpenWebUiFoldersAndTagsFromDb,
  extractOpenWebUiFoldersAndTagsFromSnapshot,
  readOpenWebUiFoldersAndTags,
} from "./folder-tag-extractor";
import { folderTagSupport, } from "./folder-tag-support";

setDefaultTimeout(30_000,);

function makeTmpRoot(): string {
  const base = path.join(process.cwd(), ".tmp", "openwebui-import-tests",);
  fs.mkdirSync(base, { recursive: true, },);
  return fs.mkdtempSync(path.join(base, "s4-",),);
}

function makeFixtureDb(dbPath: string,): Database {
  const db = new Database(dbPath,);
  db.exec(`
    CREATE TABLE chat (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      title TEXT,
      folder_id TEXT
    );

    CREATE TABLE folder (
      id TEXT PRIMARY KEY,
      parent_id TEXT,
      user_id TEXT,
      name TEXT,
      items TEXT,
      meta TEXT,
      data TEXT,
      is_expanded INTEGER
    );

    CREATE TABLE tag (
      id TEXT PRIMARY KEY,
      name TEXT,
      user_id TEXT,
      meta TEXT
    );

    CREATE TABLE resource_tag (
      resource_type TEXT,
      resource_id TEXT,
      tag_id TEXT,
      user_id TEXT,
      created_at INTEGER
    );

    -- folder hierarchy: Projects -> RPG
    INSERT INTO folder (id, parent_id, user_id, name, data)
    VALUES ('f-root', NULL, 'user-1', 'Projects', '{"files":[],"model_ids":[]}');
    INSERT INTO folder (id, parent_id, user_id, name, data)
    VALUES ('f-child', 'f-root', 'user-1', 'RPG', '{"system_prompt":"You are a secret GM.","model_ids":["m1"],"files":["f.txt"]}');

    -- chats
    INSERT INTO chat (id, user_id, title, folder_id) VALUES ('c1', 'user-1', 'Chat 1', 'f-child');
    INSERT INTO chat (id, user_id, title, folder_id) VALUES ('c2', 'user-1', 'Chat 2', 'f-root');
    INSERT INTO chat (id, user_id, title, folder_id) VALUES ('c3', 'user-1', 'Chat 3', NULL);
    -- chat with missing folder ref (orphan folder ref case)
    INSERT INTO chat (id, user_id, title, folder_id) VALUES ('c-orphan-folder', 'user-1', 'Orphan folder chat', 'missing-folder');
  `,);

  // 64 tags (64-like), including case/trim variants to prove normalization.
  const insertTag = db.prepare("INSERT INTO tag (id, name, user_id) VALUES (?, ?, 'user-1')",);
  for (let i = 0; i < 64; i++) {
    insertTag.run(`tag-${i}`, `Topic ${i}`,);
  }

  // duplicate-name rows that should normalize/dedupe with Topic 0 and Topic 1
  insertTag.run("tag-dup-0", " topic 0 ",);
  insertTag.run("tag-dup-1", "TOPIC 1",);

  // 158 chat-tag links total, all resource_type=chat.
  const insertLink = db.prepare(
    "INSERT INTO resource_tag (resource_type, resource_id, tag_id, user_id, created_at) VALUES ('chat', ?, ?, 'user-1', ?)",
  );

  let n = 0;
  // Spread links across chats c1/c2/c3 deterministically.
  const chats = ["c1", "c2", "c3",] as const;
  for (let i = 0; i < 64; i++) {
    const chatId = chats[i % chats.length] ?? chats[0];
    insertLink.run(chatId, `tag-${i}`, 1700000000 + n,);
    n++;
  }

  // 94 more links (to reach 158) by linking additional (chat,tag) pairs without duplicating.
  for (let i = 0; i < 64; i++) {
    const primary = chats[i % chats.length] ?? chats[0];
    const secondary = chats[(i + 1) % chats.length] ?? chats[0];
    if (secondary !== primary) {
      insertLink.run(secondary, `tag-${i}`, 1700001000 + n,);
      n++;
      if (n >= 158) { break; }
    }
  }

  for (let i = 0; i < 64 && n < 158; i++) {
    const primary = chats[i % chats.length] ?? chats[0];
    const tertiary = chats[(i + 2) % chats.length] ?? chats[0];
    if (tertiary !== primary) {
      insertLink.run(tertiary, `tag-${i}`, 1700002000 + n,);
      n++;
    }
  }

  // Ensure we actually hit 158.
  if (n !== 158) {
    throw new Error(`fixture expected 158 links, got ${n}`,);
  }

  // Duplicate link rows (same chat+tag) that should be deduped.
  insertLink.run("c1", "tag-0", 1700009000,);
  insertLink.run("c1", "tag-dup-0", 1700009001,); // same normalized tag as tag-0

  // Non-chat resource_type should be ignored.
  db.prepare(
    "INSERT INTO resource_tag (resource_type, resource_id, tag_id, user_id, created_at) VALUES ('note', 'n1', 'tag-0', 'user-1', 1700000000)",
  ).run();

  // Orphan tag ref (missing tag row) on an existing chat.
  insertLink.run("c2", "missing-tag", 1700008000,);

  // Orphan chat ref (missing chat row) with an existing tag.
  insertLink.run("missing-chat", "tag-1", 1700008001,);

  return db;
}

function countLinks(db: Database,): number {
  const row = db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM resource_tag WHERE resource_type='chat'",).get();
  return row?.c ?? 0;
}

describe("openwebui folder/tag extractor", () => {
  let dir: string;
  const openDbs: Database[] = [];

  afterEach(() => {
    for (const db of openDbs.splice(0,)) {
      try {
        db.close();
      } catch { /* already closed */ }
    }

    if (dir) { fs.rmSync(dir, { recursive: true, force: true, },); }
  },);

  test("represents 64-like tag names and chat-tag links without loss; foldered chats retain folder path metadata; system_prompt inert", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeFixtureDb(dbPath,);
    openDbs.push(db,);

    // Sanity: fixture really has 158 logical chat links + 4 extra (2 dup + 1 orphan-tag + 1 orphan-chat) = 162 chat rows.
    expect(countLinks(db,),).toBe(162,);

    const result = extractOpenWebUiFoldersAndTagsFromDb(db,);

    // 64 normalized tags + 1 orphan-tag key = 65.
    const realTags = result.tags.filter((t,) => !t.key.startsWith("orphan-tag:",));
    expect(realTags.length,).toBe(64,);

    // Every topic 0..63 is represented (case/trim normalized).
    for (let i = 0; i < 64; i++) {
      const key = `topic ${i}`;
      const found = result.tags.find((t,) => t.key === key);
      expect(found,).toBeDefined();
      if (i !== 1) { expect(found?.name,).toBe(`Topic ${i}`,); }
    }

    // Duplicate-name source ids are merged into the normalized tag.
    // Canonical name is deterministic (sorted by normalized key, trimmed name, source id).
    const topic0 = result.tags.find((t,) => t.key === "topic 0");
    expect(topic0?.sourceTagIds,).toEqual(["tag-0", "tag-dup-0",],);
    expect(topic0?.name,).toBe("Topic 0",); // "Topic 0" < "topic 0" (trimmed dup) by code-point
    const topic1 = result.tags.find((t,) => t.key === "topic 1");
    expect(topic1?.sourceTagIds,).toEqual(["tag-1", "tag-dup-1",],);
    expect(topic1?.name,).toBe("TOPIC 1",); // "TOPIC 1" < "Topic 1" by code-point (deterministic pick)

    // 64 primary + 64 secondary + 30 tertiary = 158 unique links, plus 1 orphan-chat ref with a real tag.
    const nonOrphanLinks = result.chatTagLinks.filter((l,) => !l.tagKey.startsWith("orphan-tag:",));
    expect(nonOrphanLinks.length,).toBe(159,);

    // No duplicate (chat,tagKey) pairs.
    const linkKeys = result.chatTagLinks.map((l,) => `${l.sourceChatId}\u0000${l.tagKey}`);
    expect(new Set(linkKeys,).size,).toBe(linkKeys.length,);

    // A specific association is present.
    expect(result.chatTagLinks.some((l,) => l.sourceChatId === "c1" && l.tagKey === "topic 0"),).toBe(true,);

    // Folder hierarchy/path preserved.
    const child = result.folders.find((f,) => f.sourceFolderId === "f-child");
    expect(child,).toBeDefined();
    expect(child?.name,).toBe("RPG",);
    expect(child?.parentSourceFolderId,).toBe("f-root",);
    expect(child?.path,).toBe("Projects/RPG",);

    const root = result.folders.find((f,) => f.sourceFolderId === "f-root");
    expect(root?.path,).toBe("Projects",);
    expect(root?.parentSourceFolderId,).toBeNull();

    // Foldered chats retain folder name/path metadata.
    const p1 = result.chatProvenance.find((p,) => p.sourceChatId === "c1");
    expect(p1?.folder,).toEqual({ sourceFolderId: "f-child", name: "RPG", path: "Projects/RPG", },);
    const p2 = result.chatProvenance.find((p,) => p.sourceChatId === "c2");
    expect(p2?.folder,).toEqual({ sourceFolderId: "f-root", name: "Projects", path: "Projects", },);
    const p3 = result.chatProvenance.find((p,) => p.sourceChatId === "c3");
    expect(p3?.folder,).toBeNull();

    // system_prompt NOT auto-applied; kept only as inert/provenance data.
    expect(child?.inertData.systemPrompt,).toBe("You are a secret GM.",);
    expect(child?.inertData.modelIds,).toEqual(["m1",],);
    // No top-level applied systemPrompt field.
    expect("systemPrompt" in (child ?? {}),).toBe(false,);
    expect("system_prompt" in (child ?? {}),).toBe(false,);
    // The inertData name signals opt-in/provenance boundary.
    expect(Object.keys(child?.inertData ?? {},).sort(),).toEqual(["modelIds", "systemPrompt",],);
  });

  test("rerun is idempotent (no duplicate tags/links)", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeFixtureDb(dbPath,);
    openDbs.push(db,);

    const a = extractOpenWebUiFoldersAndTagsFromDb(db,);
    const b = extractOpenWebUiFoldersAndTagsFromDb(db,);

    expect(b,).toEqual(a,);
    expect(new Set(a.tags.map((t,) => t.key),).size,).toBe(a.tags.length,);
    expect(new Set(a.chatTagLinks.map((l,) => `${l.sourceChatId}\u0000${l.tagKey}`),).size,).toBe(
      a.chatTagLinks.length,
    );

    expect(new Set(a.folders.map((f,) => f.sourceFolderId),).size,).toBe(a.folders.length,);
  });

  test("orphan folder/tag refs produce warnings, not import failure", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeFixtureDb(dbPath,);
    openDbs.push(db,);

    const result = extractOpenWebUiFoldersAndTagsFromDb(db,);

    // Missing folder referenced by chat.
    expect(result.warnings.some((w,) => w.includes("missing-folder",) && w.includes("missing folder",)),).toBe(true,);
    const orphanFolderChat = result.chatProvenance.find((p,) => p.sourceChatId === "c-orphan-folder");
    expect(orphanFolderChat?.folder,).toEqual({
      sourceFolderId: "missing-folder",
      name: "missing-folder",
      path: "missing-folder",
    },);

    // Missing tag referenced by resource_tag.
    expect(result.warnings.some((w,) => w.includes("missing-tag",) && w.includes("missing tag",)),).toBe(true,);
    const orphanTag = result.tags.find((t,) => t.key === "orphan-tag:missing-tag");
    expect(orphanTag,).toBeDefined();
    expect(result.chatTagLinks.some((l,) => l.sourceChatId === "c2" && l.tagKey === "orphan-tag:missing-tag"),).toBe(
      true,
    );

    // Missing chat referenced by resource_tag.
    expect(result.warnings.some((w,) => w.includes("missing-chat",) && w.includes("missing chat",)),).toBe(true,);
    expect(
      result.chatTagLinks.some((l,) => l.sourceChatId === "missing-chat" && l.tagKey === "topic 1"),
    ).toBe(true,);

    // Still returns structured result (no failure).
    expect(result.tags.length,).toBeGreaterThan(0,);
    expect(result.folders.length,).toBe(2,);
  });

  test("accepts snapshot path (convenience API) and is deterministic", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeFixtureDb(dbPath,);
    db.close();

    const a = extractOpenWebUiFoldersAndTagsFromSnapshot(dbPath,);
    const b = extractOpenWebUiFoldersAndTags(dbPath,);
    expect(b,).toEqual(a,);
    expect(a.folders.map((f,) => f.path),).toEqual(["Projects", "Projects/RPG",],);
  });

  test("readOpenWebUiFoldersAndTags snapshots the source root and returns a manifest", () => {
    dir = makeTmpRoot();
    const sourceRoot = path.join(dir, "source",);
    fs.mkdirSync(sourceRoot, { recursive: true, },);
    const db = makeFixtureDb(path.join(sourceRoot, "webui.db",),);
    db.close();

    const out = readOpenWebUiFoldersAndTags(sourceRoot, { redactHomePath: null, },);
    try {
      expect(out.folders.map((f,) => f.path),).toEqual(["Projects", "Projects/RPG",],);
      expect(out.manifest.counts.folder,).toBe(2,);
      expect(out.sourceRoot,).toBe(fs.realpathSync(sourceRoot,),);
    } finally {
      out.cleanup();
    }
  });

  test("folderTagSupport exposes deterministic helpers shared by the extractor modules", () => {
    expect(folderTagSupport.compareStrings("a", "b",),).toBe(-1,);
    expect(folderTagSupport.compareStrings("b", "a",),).toBe(1,);
    expect(folderTagSupport.compareStrings("a", "a",),).toBe(0,);
    expect(folderTagSupport.normalizeTagKey("  Topic 1 ",),).toBe("topic 1",);

    const inert = folderTagSupport.parseFolderInertData(
      JSON.stringify({ system_prompt: "inert", model_ids: ["m1", "", 2,], },),
    );

    expect(inert.systemPrompt,).toBe("inert",);
    expect(inert.modelIds,).toEqual(["m1",],);
    expect(folderTagSupport.parseFolderInertData(null,),).toEqual({ systemPrompt: null, modelIds: [], },);
  });
});

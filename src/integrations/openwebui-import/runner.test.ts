// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterEach, describe, expect, setDefaultTimeout, test, } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import type { Config, } from "../../config/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { OpenWebUiImportError, } from "./redaction";
import { assertNotOpenWebUiRestoreTarget, detectOpenWebUiRestoreTarget, } from "./restore-guard";
import {
  type OpenWebUiImportPlan,
  type OpenWebUiImportStep,
  runOpenWebUiImport,
} from "./runner";

setDefaultTimeout(30_000,);

const SECRET_SENTINELS = [
  "SECRET-EMAIL-SENTINEL",
  "SECRET-PASSWORD-SENTINEL",
  "SECRET-APIKEY-SENTINEL",
  "SECRET-AUTH-EMAIL",
  "SECRET-AUTH-PASSWORD",
  "SECRET-AUTH-SESSION",
  "SECRET-CONFIG-SENTINEL",
] as const;

const tmpRoots: string[] = [];

function makeTmpDir(prefix: string,): string {
  const base = path.join(process.cwd(), ".tmp", "openwebui-import-tests",);
  fs.mkdirSync(base, { recursive: true, },);
  const dir = fs.mkdtempSync(path.join(base, prefix,),);
  tmpRoots.push(dir,);
  return dir;
}

afterEach(() => {
  for (const dir of tmpRoots.splice(0,)) {
    fs.rmSync(dir, { recursive: true, force: true, },);
  }
},);

function makeSourceFixture(root: string,): string {
  const dbPath = path.join(root, "webui.db",);
  const db = new Database(dbPath,);
  db.exec(`
    CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL);
    INSERT INTO alembic_version (version_num) VALUES ('3b7e1c9a5f20');

    CREATE TABLE auth (
      id TEXT PRIMARY KEY,
      email TEXT,
      password TEXT,
      session_stamp TEXT,
      created_at INTEGER
    );
    INSERT INTO auth (id, email, password, session_stamp, created_at)
    VALUES ('a1', 'SECRET-AUTH-EMAIL', 'SECRET-AUTH-PASSWORD', 'SECRET-AUTH-SESSION', 1710000000);

    CREATE TABLE user (
      id TEXT PRIMARY KEY,
      name TEXT,
      username TEXT,
      email TEXT,
      password TEXT,
      api_key TEXT,
      profile_image_url TEXT,
      role TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );
    INSERT INTO user (id, name, username, email, password, api_key, profile_image_url, role, created_at, updated_at)
    VALUES ('u1', 'Source User', 'source-user', 'SECRET-EMAIL-SENTINEL', 'SECRET-PASSWORD-SENTINEL', 'SECRET-APIKEY-SENTINEL', NULL, 'user', 1710000000, 1710000000);

    CREATE TABLE config (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      data TEXT,
      version INTEGER,
      created_at INTEGER,
      updated_at INTEGER
    );
    INSERT INTO config (data, version, created_at, updated_at)
    VALUES ('{"api_key":"SECRET-CONFIG-SENTINEL","tool_config":"safe"}', 1, 1710000000, 1710000000);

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
    VALUES (
      'c1',
      'u1',
      'Source chat',
      '{"id":"c1","title":"Source chat","models":["llama3"],"params":{},"tags":[]}',
      'm2',
      1710000000,
      1710000001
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
    VALUES ('m1', 'c1', 'user', NULL, '"hello from source"', NULL, NULL, 1710000000);
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
    VALUES ('m2', 'c1', 'assistant', 'm1', '"reply from source"', NULL, 'llama3', 1710000001);

    CREATE TABLE memory (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      content TEXT,
      type TEXT,
      path TEXT,
      meta TEXT,
      folder_id TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );
    INSERT INTO memory (id, user_id, content, type, created_at, updated_at)
    VALUES ('mem1', 'u1', 'PRIVATE-MEMORY-SENTINEL', 'user', 1710000000, 1710000000);

    CREATE TABLE note (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      title TEXT,
      data TEXT,
      meta TEXT,
      folder_id TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );
    INSERT INTO note (id, user_id, title, data, created_at, updated_at)
    VALUES ('note1', 'u1', 'Private note', '{"content":"PRIVATE-NOTE-SENTINEL"}', 1710000000, 1710000000);
  `,);

  db.close(false,);
  return dbPath;
}

function findStep(plan: OpenWebUiImportPlan, id: string,): OpenWebUiImportStep {
  const step = plan.steps.find((entry,) => entry.id === id);
  if (!step) { throw new Error(`missing step ${id}`,); }
  return step;
}

describe("openwebui import runner", () => {
  test("dry-run produces a redacted plan without writes and denies secrets", async () => {
    const sourceDir = makeTmpDir("source-",);
    const sourceDbPath = makeSourceFixture(sourceDir,);
    const sourceBytesBefore = fs.readFileSync(sourceDbPath,);

    const plan = await runOpenWebUiImport({
      sourceRoot: sourceDir,
      redactHomePath: process.cwd(),
    },);

    const serialized = JSON.stringify(plan,);

    expect(plan.kind,).toBe("openwebui-import-plan",);
    expect(plan.mode,).toBe("dry-run",);
    expect(plan.commit,).toBeNull();
    expect(plan.source.manifest.sourceRoot.startsWith("~",),).toBe(true,);
    expect(serialized.includes(process.cwd(),),).toBe(false,);
    for (const sentinel of SECRET_SENTINELS) {
      expect(serialized.includes(sentinel,), sentinel,).toBe(false,);
    }

    expect(plan.skippedSecrets,).toBeGreaterThan(0,);

    expect(findStep(plan, "S2-chats",).counts,).toEqual({ chats: 1, messages: 2, },);
    expect(findStep(plan, "S9-secrets",).counts.skippedSecrets,).toBeGreaterThan(0,);

    const memoriesStep = findStep(plan, "S6-memories-notes",);
    expect(memoriesStep.status,).toBe("skipped",);
    expect(memoriesStep.counts,).toEqual({ memories: 0, notes: 0, },);
    expect(serialized.includes("PRIVATE-MEMORY-SENTINEL",),).toBe(false,);
    expect(serialized.includes("PRIVATE-NOTE-SENTINEL",),).toBe(false,);

    const knowledgeStep = findStep(plan, "S7-knowledge",);
    expect(knowledgeStep.status,).toBe("skipped",);
    expect(knowledgeStep.warnings.join(" ",),).toContain("opt-in",);

    expect(fs.readFileSync(sourceDbPath,),).toEqual(sourceBytesBefore,);
  });

  test("memories/notes and knowledge reembed stay opt-in plan steps", async () => {
    const sourceDir = makeTmpDir("optin-",);
    makeSourceFixture(sourceDir,);

    const plan = await runOpenWebUiImport({
      sourceRoot: sourceDir,
      includeMemories: true,
      includeNotes: true,
      knowledgeReembed: true,
      redactHomePath: process.cwd(),
    },);

    const memoriesStep = findStep(plan, "S6-memories-notes",);
    expect(memoriesStep.status,).toBe("planned",);
    expect(memoriesStep.counts,).toEqual({ memories: 1, notes: 1, },);

    const knowledgeStep = findStep(plan, "S7-knowledge",);
    expect(knowledgeStep.status,).toBe("planned",);
    expect(knowledgeStep.warnings.join(" ",),).toContain("No loop-lore RAG ingest pipeline",);
  });

  test("explicit commit imports chats into loop-lore and leaves source untouched", async () => {
    const sourceDir = makeTmpDir("commit-source-",);
    const sourceDbPath = makeSourceFixture(sourceDir,);
    const sourceBytesBefore = fs.readFileSync(sourceDbPath,);
    const uploadDir = makeTmpDir("commit-upload-",);
    const fixture: TestDb = await createTestDb();
    try {
      const ownerId = await insertUsers(fixture.db, `owner-${Date.now()}`, "Owner",);
      await fixture.db.insertInto("actors",).values({
        id: ownerId,
        actor_type: "human",
        display_name: "Owner",
        user_id: ownerId,
        owner_id: ownerId,
        agent_type: "human",
      } as never,).execute();

      const config = {
        assistant: { enabled: false, },
        encryption: { compressThreshold: 1024, compressAlgorithm: "gzip", },
        generation: { providers: { openaiCompatible: [], }, defaultProvider: null, },
        nsfw: { allowNsfw: true, nsfwMinAge: 18, },
      } as unknown as Config;

      const plan = await runOpenWebUiImport({
        sourceRoot: sourceDir,
        mode: "commit",
        redactHomePath: process.cwd(),
        commit: {
          database: fixture.db,
          config,
          userId: ownerId,
          uploadDir,
        },
      },);

      expect(plan.mode,).toBe("commit",);
      expect(plan.commit?.chatsImported,).toBe(1,);
      expect(plan.commit?.messagesImported,).toBe(2,);
      expect(findStep(plan, "S2-chats",).status,).toBe("committed",);
      for (const sentinel of SECRET_SENTINELS) {
        expect(JSON.stringify(plan,).includes(sentinel,), sentinel,).toBe(false,);
      }

      const chats = await fixture.db.selectFrom("chats",).selectAll().execute();
      expect(chats,).toHaveLength(1,);
      expect(chats[0]?.created_by,).toBe(ownerId,);
      const messages = await fixture.db.selectFrom("messages",).selectAll()
        .where("chat_id", "=", chats[0]!.id,).execute();

      expect(messages,).toHaveLength(2,);
      expect(fs.readFileSync(sourceDbPath,),).toEqual(sourceBytesBefore,);
    } finally {
      await destroyTestDb(fixture,);
    }
  });

  test("restore guard refuses an OpenWebUI source database", async () => {
    const sourceDir = makeTmpDir("guard-",);
    const sourceDbPath = makeSourceFixture(sourceDir,);

    const detection = detectOpenWebUiRestoreTarget(sourceDbPath,);
    expect(detection.isOpenWebUiDb,).toBe(true,);
    expect(detection.matchedTables,).toContain("chat_message",);
    expect(() => assertNotOpenWebUiRestoreTarget(sourceDbPath,)).toThrow(OpenWebUiImportError,);
    expect(() => assertNotOpenWebUiRestoreTarget(sourceDbPath,)).toThrow(
      /Refusing to restore an OpenWebUI database/,
    );
  });
});

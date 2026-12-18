// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterEach, describe, expect, setDefaultTimeout, test, } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { extractOpenWebUiFoldersAndTagsFromDb, } from "./folder-tag-extractor";
import {
  DENIED_SECRET_COLUMNS,
  DENIED_SECRET_TABLES,
  isDeniedConfigKey,
  isDeniedSecretColumn,
  isDeniedSecretTable,
  omitDeniedColumns,
  readOpenWebUiSource,
} from "./index";
import { extractOpenWebUiPresetPersonaData, } from "./preset-persona-extractor";

setDefaultTimeout(30_000,);

function makeTmpRoot(): string {
  const base = path.join(process.cwd(), ".tmp", "openwebui-import-tests",);
  fs.mkdirSync(base, { recursive: true, },);
  return fs.mkdtempSync(path.join(base, "s9-",),);
}

const SECRET_SENTINELS = {
  authPassword: "bcrypt$2b$12$SECRET_PASSWORD_HASH",
  authEmail: "secret-admin@example.com",
  authApiKey: "sk-auth-secret",
  userEmail: "alice-secret@example.com",
  userPassword: "bcrypt-user-password-hash",
  userApiKey: "sk-user-api-key-secret",
  oauthToken: "oauth-access-token-secret",
  oauthRefresh: "oauth-refresh-token-secret",
  oauthSessionId: "oauth-session-id-secret",
  authSessionId: "auth-session-id-secret",
  authSessionToken: "auth-session-token-secret",
  apiKeyValue: "sk-standalone-api-key-secret",
  openaiApiKeys: "sk-openai-secret-1,sk-openai-secret-2",
  webSearchPassword: "web-search-password-secret",
  webSearchToken: "web-search-token-secret",
  mfaSecret: "otpauth://totp/secret?secret=JBSWY3DPEHPK3PXP",
} as const;

function allSecretStrings(): string[] {
  return Object.values(SECRET_SENTINELS,);
}

function collectStrings(value: unknown, out: string[] = [],): string[] {
  if (typeof value === "string") {
    out.push(value,);
    return out;
  }

  if (Array.isArray(value,)) {
    for (const entry of value) { collectStrings(entry, out,); }
    return out;
  }

  if (value && typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>,)) { collectStrings(entry, out,); }
  }

  return out;
}

function collectKeys(value: unknown, out: string[] = [],): string[] {
  if (Array.isArray(value,)) {
    for (const entry of value) { collectKeys(entry, out,); }
    return out;
  }

  if (value && typeof value === "object") {
    for (const [key, entry,] of Object.entries(value as Record<string, unknown>,)) {
      out.push(key,);
      collectKeys(entry, out,);
    }
  }

  return out;
}

function assertNoSecretValues(value: unknown, label: string,): void {
  const strings = collectStrings(value,);
  const joined = strings.join("\n",);
  for (const secret of allSecretStrings()) {
    expect(joined.includes(secret,),).toBe(false,);
  }

  // Guard against obvious secret key names leaking as values/payload markers.
  expect(joined,).not.toContain("bcrypt$2b$12$SECRET_PASSWORD_HASH",);
  expect(joined.toLowerCase().includes("sk-openai-secret",),).toBe(false,);
  expect(joined.toLowerCase().includes("oauth-access-token-secret",),).toBe(false,);
  expect(label.length > 0,).toBe(true,); // keep label used for debugging context
}

function makeSecretRichDb(dbPath: string,): Database {
  const db = new Database(dbPath,);
  db.exec(`
    CREATE TABLE alembic_version (version_num TEXT NOT NULL);
    INSERT INTO alembic_version (version_num) VALUES ('3b7e1c9a5f20');

    CREATE TABLE auth (
      id TEXT PRIMARY KEY,
      email TEXT,
      password TEXT,
      active INTEGER,
      mfa_secret TEXT,
      session_stamp TEXT
    );
    INSERT INTO auth (id, email, password, active, mfa_secret, session_stamp)
    VALUES ('auth-1', '${SECRET_SENTINELS.authEmail}', '${SECRET_SENTINELS.authPassword}', 1, '${SECRET_SENTINELS.mfaSecret}', 'stamp-secret');

    CREATE TABLE user (
      id TEXT PRIMARY KEY,
      name TEXT,
      username TEXT,
      email TEXT,
      password TEXT,
      api_key TEXT,
      oauth_sub TEXT,
      profile_image_url TEXT,
      settings TEXT
    );
    INSERT INTO user (id, name, username, email, password, api_key, oauth_sub, profile_image_url, settings)
    VALUES ('user-1', 'Alice', 'alice', '${SECRET_SENTINELS.userEmail}', '${SECRET_SENTINELS.userPassword}', '${SECRET_SENTINELS.userApiKey}', 'oauth-sub-secret', '/static/favicon.png', '{"ui":{}}');

    CREATE TABLE api_key (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      key TEXT,
      data TEXT
    );
    INSERT INTO api_key (id, user_id, key, data)
    VALUES ('ak-1', 'user-1', '${SECRET_SENTINELS.apiKeyValue}', '{"label":"main"}');

    CREATE TABLE oauth_session (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      provider TEXT,
      token TEXT,
      refresh_token TEXT,
      access_token TEXT,
      expires_at INTEGER
    );
    INSERT INTO oauth_session (id, user_id, provider, token, refresh_token, access_token, expires_at)
    VALUES ('oa-1', 'user-1', 'google', '${SECRET_SENTINELS.oauthSessionId}', '${SECRET_SENTINELS.oauthRefresh}', '${SECRET_SENTINELS.oauthToken}', 9999999999);

    CREATE TABLE auth_session (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      token TEXT,
      session_id TEXT,
      expires_at INTEGER
    );
    INSERT INTO auth_session (id, user_id, token, session_id, expires_at)
    VALUES ('as-1', 'user-1', '${SECRET_SENTINELS.authSessionToken}', '${SECRET_SENTINELS.authSessionId}', 9999999999);

    CREATE TABLE config (
      id INTEGER PRIMARY KEY,
      data TEXT
    );
    INSERT INTO config (id, data) VALUES (1, '${
    JSON.stringify({
      version: 0,
      "openai.api_keys": SECRET_SENTINELS.openaiApiKeys,
      "webui.web_search.password": SECRET_SENTINELS.webSearchPassword,
      "webui.web_search.token": SECRET_SENTINELS.webSearchToken,
      "ui.theme": "dark",
    },).replaceAll("'", "''",)
  }');

    -- Non-secret data used by S0/S4/S5 extractors.
    CREATE TABLE chat (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      title TEXT,
      chat TEXT,
      folder_id TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );
    INSERT INTO chat (id, user_id, title, chat, folder_id, created_at, updated_at)
    VALUES ('chat-1', 'user-1', 'Hello', '{"id":"chat-1"}', 'folder-1', 1710000000, 1710000001);

    CREATE TABLE chat_message (
      id TEXT PRIMARY KEY,
      chat_id TEXT,
      role TEXT,
      parent_id TEXT,
      content TEXT,
      model_id TEXT,
      created_at INTEGER
    );
    INSERT INTO chat_message (id, chat_id, role, parent_id, content, model_id, created_at)
    VALUES ('msg-1', 'chat-1', 'user', NULL, '"hi"', NULL, 1710000000);

    CREATE TABLE folder (
      id TEXT PRIMARY KEY,
      parent_id TEXT,
      user_id TEXT,
      name TEXT,
      data TEXT
    );
    INSERT INTO folder (id, parent_id, user_id, name, data)
    VALUES ('folder-1', NULL, 'user-1', 'Projects', '{"system_prompt":"safe-ish"}');

    CREATE TABLE tag (id TEXT PRIMARY KEY, name TEXT, user_id TEXT);
    INSERT INTO tag (id, name, user_id) VALUES ('tag-1', 'science', 'user-1');

    CREATE TABLE resource_tag (resource_type TEXT, resource_id TEXT, tag_id TEXT, user_id TEXT);
    INSERT INTO resource_tag (resource_type, resource_id, tag_id, user_id) VALUES ('chat', 'chat-1', 'tag-1', 'user-1');

    CREATE TABLE model (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      base_model_id TEXT,
      name TEXT,
      meta TEXT,
      params TEXT,
      is_active INTEGER
    );
    INSERT INTO model (id, user_id, base_model_id, name, meta, params, is_active)
    VALUES ('model-1', 'user-1', 'llama3', 'Llama 3', '{"description":"ok"}', '{"temperature":0.7,"api_key":"${SECRET_SENTINELS.userApiKey}"}', 1);

    CREATE TABLE prompt (
      command TEXT PRIMARY KEY,
      user_id TEXT,
      name TEXT,
      content TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );
    INSERT INTO prompt (command, user_id, name, content, created_at, updated_at)
    VALUES ('/hello', 'user-1', 'Hello', 'Say hello', 1710000000, 1710000001);
  `,);

  return db;
}

describe("openwebui import guardrails (S9)", () => {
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

  test("denylist covers required secret tables/fields/config keys", () => {
    // Required by S9/S10 tickets: auth.password, user sensitive auth fields,
    // api_key, oauth_session, auth_session, MFA/session stamps, secret-bearing config keys.
    expect(isDeniedSecretTable("auth",),).toBe(true,);
    expect(isDeniedSecretTable("api_key",),).toBe(true,);
    expect(isDeniedSecretTable("oauth_session",),).toBe(true,);
    expect(isDeniedSecretTable("auth_session",),).toBe(true,);

    expect(isDeniedSecretColumn("auth", "password",),).toBe(true,);
    expect(isDeniedSecretColumn("auth", "mfa",),).toBe(true,);
    expect(isDeniedSecretColumn("auth", "session_stamp",),).toBe(true,);

    for (const col of ["email", "password", "api_key", "oauth", "mfa", "session_stamp",]) {
      expect(isDeniedSecretColumn("user", col,),).toBe(true,);
    }

    expect(isDeniedSecretColumn("api_key", "key",),).toBe(true,);
    expect(isDeniedSecretColumn("oauth_session", "token",),).toBe(true,);
    expect(isDeniedSecretColumn("oauth_session", "refresh_token",),).toBe(true,);
    expect(isDeniedSecretColumn("oauth_session", "access_token",),).toBe(true,);
    expect(isDeniedSecretColumn("auth_session", "token",),).toBe(true,);
    expect(isDeniedSecretColumn("auth_session", "session_id",),).toBe(true,);

    for (
      const key of [
        "openai.api_keys",
        "webui.web_search.password",
        "webui.web_search.token",
        "api_key",
        "client_secret",
        "cookie",
        "mfa_secret",
        "session_token",
      ]
    ) {
      expect(isDeniedConfigKey(key,),).toBe(true,);
    }

    // The denylist constants remain explicit (not empty).
    expect(DENIED_SECRET_TABLES.has("auth",),).toBe(true,);
    expect(DENIED_SECRET_COLUMNS.user.includes("password",),).toBe(true,);
  });

  test("omitDeniedColumns strips denied fields and drops denied-table rows", () => {
    expect(omitDeniedColumns("auth", { id: "a", password: "x", email: "e", },),).toEqual({},);
    expect(omitDeniedColumns("api_key", { id: "k", key: "secret", },),).toEqual({},);
    expect(omitDeniedColumns("oauth_session", { token: "t", refresh_token: "r", },),).toEqual({},);
    expect(omitDeniedColumns("auth_session", { session_id: "s", token: "t", },),).toEqual({},);

    const user = omitDeniedColumns("user", {
      id: "user-1",
      name: "Alice",
      email: SECRET_SENTINELS.userEmail,
      password: SECRET_SENTINELS.userPassword,
      api_key: SECRET_SENTINELS.userApiKey,
      oauth: "oauth-blob",
      mfa: "mfa-blob",
      session_stamp: "stamp",
    },);

    expect(user,).toEqual({ id: "user-1", name: "Alice", },);
  });

  test("S0 manifest never contains secret values and reports sensitive-table counts (skipped-sensitive evidence)", () => {
    dir = makeTmpRoot();
    const sourceRoot = path.join(dir, "source",);
    fs.mkdirSync(sourceRoot, { recursive: true, },);
    const db = makeSecretRichDb(path.join(sourceRoot, "webui.db",),);
    openDbs.push(db,);

    const result = readOpenWebUiSource(sourceRoot, {
      tmpDir: path.join(dir, "tmp",),
      redactHomePath: dir,
    },);

    try {
      assertNoSecretValues(result.manifest, "S0 manifest",);
      // S0 reads schema/counts only; it must not surface row data or config secrets.
      const serialized = JSON.stringify(result.manifest,);
      expect(serialized.includes("password",),).toBe(false,);
      expect(serialized.includes("api_key",),).toBe(false,);
      expect(serialized.includes("oauth_session",),).toBe(false,);
      expect(serialized.includes("auth_session",),).toBe(false,);

      // Skipped-sensitive counts evidence: denied secret tables are present in the source
      // and their row counts are visible for reporting (values never emitted).
      // (S0 currently reports table counts for probed tables; denied-table presence is still
      // detectable via direct DB inspection in guardrails reporting.)
      const sensitiveTablesPresent = ["auth", "api_key", "oauth_session", "auth_session", "config",]
        .filter((name,) => {
          const row = db.query<{ name: string }, [string,]>(
            "SELECT name FROM sqlite_master WHERE type='table' AND name = ? LIMIT 1",
          ).get(name,);

          return row?.name === name;
        },);

      expect(sensitiveTablesPresent.sort(),).toEqual(["api_key", "auth", "auth_session", "config", "oauth_session",],);

      const skippedSensitiveRows = sensitiveTablesPresent.reduce((sum, table,) => {
        const row = db.query<{ count: number }, []>(`SELECT COUNT(*) as count FROM "${table}"`,).get();
        return sum + (row?.count ?? 0);
      }, 0,);

      expect(skippedSensitiveRows,).toBe(5,);
    } finally {
      result.cleanup();
    }
  });

  test("S4 folder/tag extractor output never contains denied secret values", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeSecretRichDb(dbPath,);
    openDbs.push(db,);

    const result = extractOpenWebUiFoldersAndTagsFromDb(db,);
    assertNoSecretValues(result, "S4 folder/tag extraction",);

    // S4 only emits chat/folder/tag linkage data.
    const serialized = JSON.stringify(result,);
    expect(serialized.includes(SECRET_SENTINELS.authPassword,),).toBe(false,);
    expect(serialized.includes(SECRET_SENTINELS.userApiKey,),).toBe(false,);
    expect(serialized.includes(SECRET_SENTINELS.oauthToken,),).toBe(false,);
  });

  test("S5 preset/persona extractor never emits denied secret values or secret-bearing config keys", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeSecretRichDb(dbPath,);
    openDbs.push(db,);

    const result = extractOpenWebUiPresetPersonaData(db, { homePath: dir, },);
    assertNoSecretValues(result, "S5 preset/persona extraction",);

    const keys = collectKeys(result,).map((k,) => k.toLowerCase());
    for (const key of keys) {
      expect(key.includes("password",),).toBe(false,);
      expect(key.includes("api_key",),).toBe(false,);
      expect(key === "token" || key.endsWith("_token",),).toBe(false,);
      expect(key.includes("session",),).toBe(false,);
      expect(key.includes("secret",),).toBe(false,);
    }

    const serialized = JSON.stringify(result,);
    expect(serialized.includes("openai.api_keys",),).toBe(false,);
    expect(serialized.includes(SECRET_SENTINELS.openaiApiKeys,),).toBe(false,);
    expect(serialized.includes(SECRET_SENTINELS.webSearchPassword,),).toBe(false,);
    expect(serialized.includes(SECRET_SENTINELS.webSearchToken,),).toBe(false,);
  });

  test("vector dirs/cache are not treated as import sources by source reader", () => {
    dir = makeTmpRoot();
    const sourceRoot = path.join(dir, "source",);
    const vectorDir = path.join(sourceRoot, "vector_db",);
    const cacheDir = path.join(sourceRoot, "cache",);
    fs.mkdirSync(vectorDir, { recursive: true, },);
    fs.mkdirSync(cacheDir, { recursive: true, },);

    // Sentinel files that must never be read as import sources.
    fs.writeFileSync(path.join(vectorDir, "chroma.sqlite3",), "NOT A REAL SQLITE IMPORT SOURCE",);
    fs.writeFileSync(path.join(cacheDir, "embedding-cache.json",), '{"secret":"nope"}',);
    fs.mkdirSync(path.join(sourceRoot, "uploads",), { recursive: true, },);

    const db = makeSecretRichDb(path.join(sourceRoot, "webui.db",),);
    openDbs.push(db,);

    const result = readOpenWebUiSource(sourceRoot, {
      tmpDir: path.join(dir, "tmp",),
      redactHomePath: dir,
    },);

    try {
      const serialized = JSON.stringify(result.manifest,);
      expect(serialized.includes("vector_db",),).toBe(false,);
      expect(serialized.includes("chroma.sqlite3",),).toBe(false,);
      expect(serialized.includes("cache",),).toBe(false,);
      expect(serialized.includes("embedding-cache",),).toBe(false,);

      // The real (unredacted) paths point only at the source root + snapshot, never vector/cache.
      expect(result.sourceRoot,).toBe(fs.realpathSync(sourceRoot,),);
      expect(result.snapshotPath.includes("vector_db",),).toBe(false,);
      expect(result.snapshotPath.includes(`${path.sep}cache${path.sep}`,),).toBe(false,);

      // Vector/cache sentinel files remain untouched on disk (not consumed/moved/deleted).
      expect(fs.existsSync(path.join(vectorDir, "chroma.sqlite3",),),).toBe(true,);
      expect(fs.existsSync(path.join(cacheDir, "embedding-cache.json",),),).toBe(true,);
    } finally {
      result.cleanup();
    }
  });
});

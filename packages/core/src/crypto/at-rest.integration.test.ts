/**
 * Integration tests for crypto/at-rest.ts — tier-aware encryption enforcement.
 *
 * Coverage (post Phase D rename "private" → "at-rest"):
 *   1. `none` tier — stores plaintext as-is, no SMK needed
 *   2. `standard` tier — server-mediated AES via chat keys (existing pipeline)
 *   3. `at-rest` tier — server stores the wire payload as-is; no decrypt path
 *   4. `getChatEncryptionLevel` returns the DB value
 *   5. `isE2eOrEncrypted` recognises both envelopes
 */

import { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Kysely, sql, } from "kysely";
import type { Migration, } from "kysely/migration";
import { Migrator, } from "kysely/migration";
import { readdirSync, } from "node:fs";
import path from "node:path";

import { createSqliteDialect, } from "../../../../src/db";
import type { DB, } from "../../../../src/db/schema";
import { createLogger, } from "../logger";
import {
  assertChatKeyAvailable,
  decryptAtRest,
  encryptAtRest,
  getChatEncryptionLevel,
  isE2eOrEncrypted,
} from "./at-rest";
import { isEncryptedPayload, } from "./pipeline";
import { initSmk, SmkMissingError, } from "./smk";

const VALID_HEX_KEY = "b".repeat(64,);
const USER_ID = "at-rest-user-001";

let db: Kysely<DB>;

// Build a migration provider that scans all migration files. The
// migration specifier IS genuinely runtime-selected (readdirSync of
// src/db/migrations/); a static import would require hardcoding every
// filename. The only writeable alternative would be a generated barrel,
// which the project deliberately avoids.
/** */
function buildMigrationProvider(): {
  getMigrations: () => Promise<Record<string, Migration>>;
} {
  return {
    async getMigrations(): Promise<Record<string, Migration>> {
      const dir = path.join(__dirname, "..", "..", "..", "..", "src", "db", "migrations",);
      const files = readdirSync(dir,)
        .filter((f,) => f.endsWith(".ts",))
        .toSorted((a, b,) => a.localeCompare(b,));

      const migrations: Record<string, Migration> = {};
      for (const f of files) {
        const mod = (await import(path.join(dir, f,))) as
          | { default?: Migration }
          | Migration;

        const candidate = "default" in mod && mod.default ? mod.default : (mod as Migration);
        if (typeof candidate?.up !== "function") { continue; }
        const key = f.endsWith(".ts",) ? f.slice(0, -3,) : f;
        migrations[key] = candidate;
      }

      return migrations;
    },
  };
}

beforeAll(async () => {
  createLogger({ level: "warn", },);
  await initSmk({
    serverEncryptionKey: VALID_HEX_KEY,
    required: false,
    compressThreshold: 1024,
    compressAlgorithm: "gzip",
  },);

  const sqlite = new Database(":memory:",);
  sqlite.run("PRAGMA foreign_keys = OFF",);
  db = new Kysely<DB>({ dialect: createSqliteDialect(sqlite,), },);
  const migrator = new Migrator({ db, provider: buildMigrationProvider(), },);
  const { error, } = await migrator.migrateToLatest();
  if (error) { throw new Error(`Migration failed: ${JSON.stringify(error,)}`,); }
  await db.insertInto("users",).values({
    id: USER_ID,
    username: USER_ID,
    display_name: USER_ID,
    secret_hash: "dummy",
  },).execute();
},);

afterAll(async () => {
  // Reset process-global SMK — initSmk leaks across test files in one bun
  // process and flips isEncryptionEnabled() for later suites (e.g. login).
  await initSmk({
    required: false,
    compressThreshold: 1024,
    compressAlgorithm: "gzip",
  },);

  await db.destroy();
},);

beforeEach(async () => {
  await sql`DELETE FROM chats`.execute(db,);
},);

describe("encryptAtRest — tier-aware path", () => {
  test("none tier: stores plaintext as-is", async () => {
    const chatId = "chat-none-001";
    await db.insertInto("chats",).values({
      id: chatId,
      name: chatId,
      type: "direct",
      mode: "direct",
      created_by: USER_ID,
      encryption_level: "none",
    },).execute();

    const result = await encryptAtRest({
      database: db,
      chatId,
      plaintext: "hello world",
      encryptionLevel: "none",
    },);

    expect(result.storedContent,).toBe("hello world",);
    expect(result.wasEncrypted,).toBe(false,);
    expect(result.keyId,).toBeNull();
  });

  test("standard tier: seals outbound under the chat key, stores an envelope, round-trips", async () => {
    const chatId = "chat-standard-001";
    await db.insertInto("chats",).values({
      id: chatId,
      name: chatId,
      type: "direct",
      mode: "direct",
      created_by: USER_ID,
      encryption_level: "standard",
    },).execute();

    // Spaces/hyphens are outside the base64 alphabet, so a stored
    // envelope can only contain this string via a plaintext leak.
    const plaintext = "standard-tier outbound message";
    const result = await encryptAtRest({
      database: db,
      chatId,
      plaintext,
      encryptionLevel: "standard",
    },);

    expect(result.wasEncrypted,).toBe(true,);
    expect(typeof result.keyId,).toBe("string",);
    expect(isEncryptedPayload(result.storedContent,),).toBe(true,);
    expect(result.storedContent,).not.toContain(plaintext,);
    const recovered = await decryptAtRest({
      database: db,
      chatId,
      storedContent: result.storedContent,
      encryptionLevel: "standard",
    },);

    expect(recovered,).toBe(plaintext,);
  });
});

describe("at-rest tier — wire-passthrough semantics", () => {
  test("at-rest tier: stores whatever the caller submits (server is a passthrough)", async () => {
    const chatId = "chat-at-rest-001";
    await db.insertInto("chats",).values({
      id: chatId,
      name: chatId,
      type: "direct",
      mode: "direct",
      created_by: USER_ID,
      encryption_level: "at-rest",
    },).execute();

    const wire = JSON.stringify({
      e2e: true,
      ciphertext: "opaque-blob",
      nonce: "x",
      senderEphPubJwk: { kty: "EC", },
      chainIndex: 0,
    },);

    const result = await encryptAtRest({
      database: db,
      chatId,
      plaintext: wire,
      encryptionLevel: "at-rest",
    },);

    expect(result.storedContent,).toBe(wire,);
    expect(result.wasEncrypted,).toBe(true,);
    expect(result.keyId,).toBeNull();
  });

  test("at-rest tier: any plaintext is stored verbatim (caller is responsible for pre-encrypt)", async () => {
    const wire = "the-server-stores-verbatim";
    const out = await encryptAtRest({
      database: db,
      chatId: "ignored",
      plaintext: wire,
      encryptionLevel: "at-rest",
    },);

    expect(out.storedContent,).toBe(wire,);
    expect(out.wasEncrypted,).toBe(true,);
  });

  test("at-rest tier: an envelope from another chat is stored verbatim without adopting its key id", async () => {
    // The envelope is produced by the standard tier for a DIFFERENT chat, so
    // its key id belongs to that chat. The at-rest tier stores the payload
    // verbatim and must not claim a key id it does not own.
    const otherChatId = "chat-at-rest-other-001";
    await db.insertInto("chats",).values({
      id: otherChatId,
      name: otherChatId,
      type: "direct",
      mode: "direct",
      created_by: USER_ID,
      encryption_level: "standard",
    },).execute();

    const envelope = await encryptAtRest({
      database: db,
      chatId: otherChatId,
      plaintext: "payload owned by another chat",
      encryptionLevel: "standard",
    },);

    expect(isEncryptedPayload(envelope.storedContent,),).toBe(true,);

    const chatId = "chat-at-rest-002";
    await db.insertInto("chats",).values({
      id: chatId,
      name: chatId,
      type: "direct",
      mode: "direct",
      created_by: USER_ID,
      encryption_level: "at-rest",
    },).execute();

    const out = await encryptAtRest({
      database: db,
      chatId,
      plaintext: envelope.storedContent,
      encryptionLevel: "at-rest",
    },);

    expect(out.storedContent,).toBe(envelope.storedContent,);
    expect(out.keyId,).toBeNull();
    expect(out.wasEncrypted,).toBe(true,);
  });
});

describe("getChatEncryptionLevel", () => {
  test("returns the DB value", async () => {
    const chatId = "chat-level-check";
    await db.insertInto("chats",).values({
      id: chatId,
      name: chatId,
      type: "direct",
      mode: "direct",
      created_by: USER_ID,
      encryption_level: "standard",
    },).execute();

    const level = await getChatEncryptionLevel(db, chatId,);
    expect(level,).toBe("standard",);
  });

  test("defaults to standard for unknown chat", async () => {
    const level = await getChatEncryptionLevel(db, "nonexistent-chat-id",);
    expect(level,).toBe("standard",);
  });
});

describe("SMK not loaded — fail closed", () => {
  async function insertChat(chatId: string, level: "none" | "standard",): Promise<void> {
    await db.insertInto("chats",).values({
      id: chatId,
      name: chatId,
      type: "direct",
      mode: "direct",
      created_by: USER_ID,
      encryption_level: level,
    },).execute();
  }

  test("a standard chat refuses a write; no plaintext is returned", async () => {
    await insertChat("chat-sealed", "standard",);
    await initSmk({ required: false, compressThreshold: 1024, compressAlgorithm: "gzip", },);
    try {
      await expect(
        encryptAtRest({ database: db, chatId: "chat-sealed", plaintext: "secret", encryptionLevel: "standard", },),
      ).rejects.toBeInstanceOf(SmkMissingError,);
    } finally {
      await initSmk({
        serverEncryptionKey: VALID_HEX_KEY,
        required: false,
        compressThreshold: 1024,
        compressAlgorithm: "gzip",
      },);
    }
  });

  test("an existing none-tier chat reads and writes verbatim without the SMK", async () => {
    await insertChat("chat-legacy", "none",);
    await initSmk({ required: false, compressThreshold: 1024, compressAlgorithm: "gzip", },);
    try {
      expect(await getChatEncryptionLevel(db, "chat-legacy",),).toBe("none",);
      await expect(assertChatKeyAvailable(db, "chat-legacy",),).resolves.toBeUndefined();
      await expect(
        decryptAtRest({
          database: db,
          chatId: "chat-legacy",
          storedContent: "legacy plaintext",
          encryptionLevel: "none",
        },),
      ).resolves.toBe("legacy plaintext",);
    } finally {
      await initSmk({
        serverEncryptionKey: VALID_HEX_KEY,
        required: false,
        compressThreshold: 1024,
        compressAlgorithm: "gzip",
      },);
    }
  });
});

describe("isE2eOrEncrypted envelope detection", () => {
  test("returns true for at-rest envelope", () => {
    expect(isE2eOrEncrypted(JSON.stringify({ e2e: true, ciphertext: "abc", },),),)
      .toBeTrue();
  });

  test("returns true for server-encrypted envelope", () => {
    expect(isE2eOrEncrypted(JSON.stringify({ enc: "cipher", nonce: "n1", algo: "AES-GCM", },),),)
      .toBeTrue();
  });

  test("returns false for plain text", () => {
    expect(isE2eOrEncrypted("hello world",),).toBeFalse();
  });

  test("returns false for non-object JSON", () => {
    expect(isE2eOrEncrypted('["a","b"]',),).toBeFalse();
    expect(isE2eOrEncrypted("42",),).toBeFalse();
  });

  test("returns false for malformed JSON", () => {
    expect(isE2eOrEncrypted("{not-valid",),).toBeFalse();
  });

  test("returns false for empty input", () => {
    expect(isE2eOrEncrypted("",),).toBeFalse();
  });
});

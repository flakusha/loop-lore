/**
 * Tests for crypto/at-rest.ts — tier-aware encryption layer
 */

import { beforeAll, beforeEach, describe, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../../src/db/schema";
import {
  assertChatKeyAvailable,
  assertTierKeyAvailable,
  decryptAtRest,
  encryptAtRest,
  getChatEncryptionLevel,
  needsEncryption,
} from "./at-rest";
import { compressThenEncrypt, } from "./pipeline";
import { initSmk, SmkMissingError, } from "./smk";

const NO_SMK = { required: false, compressThreshold: 128, compressAlgorithm: "gzip" as const, };

/** Mock handle whose single chat lookup answers `level`. */
function dbWithLevel(level: string | undefined,): Kysely<DB> {
  return {
    selectFrom: mock(() => ({
      select: mock(() => ({
        where: mock(() => ({
          executeTakeFirst: mock(() =>
            Promise.resolve(level === undefined ? undefined : { encryption_level: level, },)
          ),
        })),
      })),
    })),
  } as unknown as Kysely<DB>;
}

// ── Mocks ──────────────────────────────────────────────────

const mockDb = {
  selectFrom: mock(() => ({
    select: mock(() => ({
      where: mock(() => ({
        executeTakeFirst: mock(() => Promise.resolve({ encryption_level: "none", },)),
      })),
    })),
  })),
} as unknown as Kysely<DB>;

let testSmk: CryptoKey;
let testKeyId: string;

beforeAll(async () => {
  testSmk = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256, }, true, [
    "encrypt",
    "decrypt",
  ],);

  testKeyId = "test-key-001";
},);

// ── encryptAtRest ──────────────────────────────────────────

describe("encryptAtRest", () => {
  test("none tier stores plaintext as-is", async () => {
    const result = await encryptAtRest({
      database: mockDb,
      chatId: "chat-1",
      plaintext: "Hello, World!",
      encryptionLevel: "none",
    },);

    expect(result.storedContent,).toBe("Hello, World!",);
    expect(result.keyId,).toBeNull();
    expect(result.wasEncrypted,).toBeFalse();
  });

  test("pre-encrypted content stored as-is regardless of tier", async () => {
    const encrypted = await compressThenEncrypt({
      plaintext: "Already encrypted",
      chatKey: testSmk,
      keyId: testKeyId,
    },);

    const result = await encryptAtRest({
      database: mockDb,
      chatId: "chat-1",
      plaintext: encrypted,
      encryptionLevel: "none",
    },);

    expect(result.storedContent,).toBe(encrypted,);
    expect(result.wasEncrypted,).toBeFalse();
  });

  test("at-rest tier does not adopt the key id of an envelope-shaped payload", async () => {
    const envelope = await compressThenEncrypt({
      plaintext: "Already encrypted",
      chatKey: testSmk,
      keyId: testKeyId,
    },);

    const result = await encryptAtRest({
      database: mockDb,
      chatId: "chat-1",
      plaintext: envelope,
      encryptionLevel: "at-rest",
    },);

    // The at-rest tier does not encrypt: it stores the payload verbatim and
    // must not claim a key id it does not own.
    expect(result.storedContent,).toBe(envelope,);
    expect(result.keyId,).toBeNull();
    expect(result.wasEncrypted,).toBe(true,);
  });

  test("standard tier keeps an already-encrypted payload as-is (wasEncrypted stays true)", async () => {
    // The standard tier is the only tier that encrypts, so it is the only
    // one that may recognise an existing envelope. The short-circuit fires
    // before the switch, so this needs no SMK.
    const envelope = await compressThenEncrypt({
      plaintext: "Already encrypted",
      chatKey: testSmk,
      keyId: testKeyId,
    },);

    const result = await encryptAtRest({
      database: mockDb,
      chatId: "chat-1",
      plaintext: envelope,
      encryptionLevel: "standard",
    },);

    expect(result.storedContent,).toBe(envelope,);
    expect(result.keyId,).toBe(testKeyId,);
    expect(result.wasEncrypted,).toBe(true,);
  });

  test("at-rest tier stores the wire payload verbatim (server is a passthrough)", async () => {
    // Phase D: the server does not transform at-rest payloads — it
    // accepts whatever the caller submits (plaintext or client-pre-
    // encrypted wire blob) and stores it as-is. Standard-tier
    // behaviour (server encrypts via chat key) does NOT apply here.
    // True E2E (client pre-encrypts, server stores ciphertext without
    // the ability to decrypt) is deferred to Phase E+.
    const wire = JSON.stringify({
      e2e: true,
      ciphertext: "opaque-blob",
      nonce: "x",
      senderEphPubJwk: { kty: "EC", },
      chainIndex: 0,
    },);

    const result = await encryptAtRest({
      database: mockDb,
      chatId: "chat-1",
      plaintext: wire,
      encryptionLevel: "at-rest",
    },);

    expect(result.storedContent,).toBe(wire,);
    expect(result.wasEncrypted,).toBe(true,);
  });

  test("unknown encryption level throws", async () => {
    expect(
      encryptAtRest({
        database: mockDb,
        chatId: "chat-1",
        plaintext: "test",
        encryptionLevel: "unknown" as unknown as never,
      },),
    ).rejects.toThrow("Unknown encryption level",);
  });
});

// ── decryptAtRest ──────────────────────────────────────────

describe("decryptAtRest", () => {
  test("none tier returns content as-is", async () => {
    const result = await decryptAtRest({
      database: mockDb,
      chatId: "chat-1",
      storedContent: "Plaintext message",
      encryptionLevel: "none",
    },);

    expect(result,).toBe("Plaintext message",);
  });

  test("standard tier with legacy plaintext returns as-is", async () => {
    const result = await decryptAtRest({
      database: mockDb,
      chatId: "chat-1",
      storedContent: "Legacy plaintext in standard-tier chat",
      encryptionLevel: "standard",
    },);

    expect(result,).toBe("Legacy plaintext in standard-tier chat",);
  });

  test("at-rest tier returns content unchanged (server is a passthrough)", async () => {
    const wire = JSON.stringify({
      e2e: true,
      ciphertext: "client-encrypted",
      nonce: "n",
      senderEphPubJwk: { kty: "EC", },
    },);

    const result = await decryptAtRest({
      database: mockDb,
      chatId: "chat-1",
      storedContent: wire,
      encryptionLevel: "at-rest",
    },);

    expect(result,).toBe(wire,);
  });

  test("unknown encryption level throws", async () => {
    expect(
      decryptAtRest({
        database: mockDb,
        chatId: "chat-1",
        storedContent: "test",
        encryptionLevel: "unknown" as unknown as never,
      },),
    ).rejects.toThrow("Unknown encryption level",);
  });
});

// ── needsEncryption ────────────────────────────────────────

describe("needsEncryption", () => {
  test("none tier never needs encryption", () => {
    expect(needsEncryption("none", "plaintext",),).toBeFalse();
  });

  test("standard tier needs encryption for plaintext", () => {
    expect(needsEncryption("standard", "plaintext",),).toBeTrue();
  });

  test("at-rest tier reports encryption-not-needed=false for plaintext (caller must pre-encrypt)", () => {
    expect(needsEncryption("at-rest", "plaintext",),).toBeTrue();
  });

  test("already encrypted content does not need encryption", async () => {
    const encrypted = await compressThenEncrypt({
      plaintext: "test",
      chatKey: testSmk,
      keyId: testKeyId,
    },);

    expect(needsEncryption("standard", encrypted,),).toBeFalse();
  });
});

// ── getChatEncryptionLevel ─────────────────────────────────

describe("getChatEncryptionLevel", () => {
  test("returns encryption level from DB", async () => {
    const mockDbWithLevel = {
      selectFrom: mock(() => ({
        select: mock(() => ({
          where: mock(() => ({
            executeTakeFirst: mock(() => Promise.resolve({ encryption_level: "standard", },)),
          })),
        })),
      })),
    } as unknown as Kysely<DB>;

    const result = await getChatEncryptionLevel(mockDbWithLevel, "chat-1",);
    expect(result,).toBe("standard",);
  });

  test("defaults to standard when no row found (never assumed plaintext)", async () => {
    const mockDbEmpty = {
      selectFrom: mock(() => ({
        select: mock(() => ({
          where: mock(() => ({
            executeTakeFirst: mock(() => Promise.resolve(undefined,)),
          })),
        })),
      })),
    } as unknown as Kysely<DB>;

    const result = await getChatEncryptionLevel(mockDbEmpty, "chat-1",);
    expect(result,).toBe("standard",);
  });
});

// ── SMK missing: fail closed, never store plaintext ────────

describe("SMK not loaded", () => {
  // beforeEach (not beforeAll): the preload tops a key-less state up with the
  // test SMK before each test, so the disabled state must be re-established
  // after that hook has run.
  beforeEach(async () => {
    await initSmk(NO_SMK,);
  },);

  test("standard tier refuses to encrypt instead of storing plaintext", async () => {
    await expect(
      encryptAtRest({
        database: mockDb,
        chatId: "chat-1",
        plaintext: "secret",
        encryptionLevel: "standard",
      },),
    ).rejects.toBeInstanceOf(SmkMissingError,);
  });

  test("standard tier refuses to open an envelope it cannot decrypt", async () => {
    const storedContent = await compressThenEncrypt({
      plaintext: "secret",
      chatKey: testSmk,
      keyId: testKeyId,
    },);

    await expect(
      decryptAtRest({ database: mockDb, chatId: "chat-1", storedContent, encryptionLevel: "standard", },),
    ).rejects.toBeInstanceOf(SmkMissingError,);
  });

  test("an existing none-tier row passes through untouched on write and read", async () => {
    const written = await encryptAtRest({
      database: mockDb,
      chatId: "chat-1",
      plaintext: "legacy plaintext",
      encryptionLevel: "none",
    },);

    expect(written,).toEqual({ storedContent: "legacy plaintext", keyId: null, wasEncrypted: false, },);
    await expect(
      decryptAtRest({
        database: mockDb,
        chatId: "chat-1",
        storedContent: "legacy plaintext",
        encryptionLevel: "none",
      },),
    ).resolves.toBe("legacy plaintext",);
  });

  test("assertTierKeyAvailable only refuses the standard tier", () => {
    expect(() => assertTierKeyAvailable("none",)).not.toThrow();
    expect(() => assertTierKeyAvailable("at-rest",)).not.toThrow();
    expect(() => assertTierKeyAvailable("standard",)).toThrow(SmkMissingError,);
  });

  test("assertChatKeyAvailable reads the tier only to refuse a standard chat", async () => {
    await expect(assertChatKeyAvailable(dbWithLevel("none",), "chat-1",),).resolves.toBeUndefined();
    await expect(assertChatKeyAvailable(dbWithLevel("standard",), "chat-1",),).rejects.toBeInstanceOf(
      SmkMissingError,
    );

    await expect(assertChatKeyAvailable(dbWithLevel(undefined,), "chat-1",),).rejects.toBeInstanceOf(
      SmkMissingError,
    );
  });
});

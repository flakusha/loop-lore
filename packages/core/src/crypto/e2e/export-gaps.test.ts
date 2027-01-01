// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct-import coverage for the low-level E2E crypto exports: protocol
 * info strings, base64 wire codec, canonical JWK form, message-key
 * decryption, ratchet constants and DB row mapping. Expected values are the
 * literals those modules publish, so a protocol change is a visible failure.
 */
import { describe, expect, test, } from "bun:test";
import * as primitives from "./dh-ratchet-primitives";
import * as ratchet from "./double-ratchet";
import * as ephemeralConstants from "./double-ratchet-constants";
import * as sessionRow from "./e2e-session-row";
import * as wrapHelpers from "./wrap-sender-key-helpers";

describe("DH ratchet primitives", () => {
  test("publishes distinct ASCII info strings and a 256-bit message key", () => {
    expect(primitives.ROOT_KEY_INFO,).toBe("loop-lore-e2e-dh-root-step-v1",);
    expect(primitives.CHAIN_KEY_INFO,).toBe("loop-lore-e2e-dh-chain-step-v1",);
    expect(primitives.MESSAGE_KEY_INFO,).toBe("loop-lore-e2e-dh-message-key-step-v1",);
    expect(primitives.INITIAL_CHAIN_INFO,).toBe("loop-lore-e2e-dh-initial-chain-v1",);
    expect(primitives.MESSAGE_KEY_BITS,).toBe(256,);

    const infos = [
      primitives.ROOT_KEY_INFO,
      primitives.CHAIN_KEY_INFO,
      primitives.MESSAGE_KEY_INFO,
      primitives.INITIAL_CHAIN_INFO,
    ];

    expect(new Set(infos,).size,).toBe(infos.length,);
    for (const info of infos) {
      const bytes = new TextEncoder().encode(info,);
      expect(bytes.byteLength,).toBe(info.length,);
      expect(bytes.every((byte,) => byte < 128),).toBe(true,);
      expect(info.startsWith("loop-lore-e2e-",),).toBe(true,);
      expect(info.endsWith("-v1",),).toBe(true,);
    }
  });

  test("base64 codec uses the standard alphabet and round-trips bytes", () => {
    const bytes = new Uint8Array([0, 1, 2, 3,],);
    const encoded = primitives.toBase64(bytes,);
    expect(encoded,).toBe("AAECAw==",);
    expect(Array.from(primitives.fromBase64(encoded,),),).toEqual([0, 1, 2, 3,],);
  });

  test("canonicalJwk sorts keys and round-trips the JWK", () => {
    const jwk: JsonWebKey = { x: "xA", kty: "OKP", crv: "X25519", };
    const canonical = primitives.canonicalJwk(jwk,);

    expect(canonical,).toBe(JSON.stringify({ crv: "X25519", kty: "OKP", x: "xA", },),);
    expect(primitives.canonicalJwk({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, },),).toBe(canonical,);
    expect(JSON.parse(canonical,),).toEqual(jwk,);
  });

  test("decryptWithMessageKey opens an AES-GCM payload from the wire codec", async () => {
    const chainKey = new Uint8Array(32,).fill(0x42,);
    const { messageKeyBytes, } = await primitives.chainStep(chainKey,);
    const plaintext = "secret payload";

    const iv = new Uint8Array(12,).fill(0x11,);
    const key = await crypto.subtle.importKey(
      "raw",
      messageKeyBytes as Uint8Array<ArrayBuffer>,
      { name: "AES-GCM", length: primitives.MESSAGE_KEY_BITS, },
      false,
      ["encrypt",],
    );

    const sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, },
      key,
      new TextEncoder().encode(plaintext,),
    );

    const payload: primitives.DhMessagePayload = {
      ephemeralPublicJwk: { kty: "OKP", crv: "X25519", x: "xA", },
      counter: 7,
      nonce: primitives.toBase64(iv,),
      ciphertext: primitives.toBase64(new Uint8Array(sealed,),),
    };

    expect(await primitives.decryptWithMessageKey(messageKeyBytes, payload,),).toBe(plaintext,);
  });
});

describe("E2E ratchet constants", () => {
  test("ephemeral constants match the shared protocol values", () => {
    expect(ephemeralConstants.CHAIN_KEY_INFO,).toBe("loop-lore-e2e-ephemeral-chain-v1",);
    expect(ephemeralConstants.KEY_LENGTH,).toBe(32,);
    expect(ephemeralConstants.NONCE_LENGTH,).toBe(12,);

    expect(ratchet.EPHEMERAL_RATCHET_CONSTANTS,).toEqual({
      CHAIN_KEY_INFO: "loop-lore-e2e-ephemeral-chain-v1",
      KEY_LENGTH: 32,
      NONCE_LENGTH: 12,
    },);

    expect(ratchet.EPHEMERAL_RATCHET_CONSTANTS.CHAIN_KEY_INFO,).toBe(ephemeralConstants.CHAIN_KEY_INFO,);
    expect(ephemeralConstants.CHAIN_KEY_INFO,).not.toBe(primitives.CHAIN_KEY_INFO,);
  });

  test("wrap constants pin the AAD domain separator and wire sizes", () => {
    expect(wrapHelpers.AAD_PREFIX,).toBe("loop-lore-e2e-sender-key-aad-v1",);
    expect(wrapHelpers.KEY_LENGTH,).toBe(32,);
    expect(wrapHelpers.WRAP_NONCE_LENGTH,).toBe(12,);
    expect(wrapHelpers.KEY_LENGTH,).toBe(primitives.KEY_BYTES,);

    expect(Array.from(wrapHelpers.wrapAad("alice",),),).toEqual(
      Array.from(new TextEncoder().encode(`${wrapHelpers.AAD_PREFIX}:alice`,),),
    );
  });
});

describe("E2E session row mapping", () => {
  test("rowToSession maps snake_case columns and keeps nulls", () => {
    const row: sessionRow.E2eSessionsDbRow = {
      id: "sess-1",
      sender_actor_id: "alice",
      recipient_actor_id: "bob",
      chat_id: "chat-1",
      kind: "pair",
      created_at: "2026-01-01T00:00:00.000Z",
      last_message_at: null,
      revoked_at: null,
    };

    expect(sessionRow.rowToSession(row,),).toEqual({
      id: "sess-1",
      senderActorId: "alice",
      recipientActorId: "bob",
      chatId: "chat-1",
      kind: "pair",
      createdAt: "2026-01-01T00:00:00.000Z",
      lastMessageAt: null,
      revokedAt: null,
    },);
  });

  test("rowToSession preserves the group shape and timestamps", () => {
    const mapped = sessionRow.rowToSession({
      id: "sess-2",
      sender_actor_id: "alice",
      recipient_actor_id: null,
      chat_id: null,
      kind: "group",
      created_at: "2026-02-01T00:00:00.000Z",
      last_message_at: "2026-02-02T00:00:00.000Z",
      revoked_at: "2026-02-03T00:00:00.000Z",
    },);

    expect(mapped,).toEqual({
      id: "sess-2",
      senderActorId: "alice",
      recipientActorId: null,
      chatId: null,
      kind: "group",
      createdAt: "2026-02-01T00:00:00.000Z",
      lastMessageAt: "2026-02-02T00:00:00.000Z",
      revokedAt: "2026-02-03T00:00:00.000Z",
    },);
  });
});

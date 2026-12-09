// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser-compatible compression and encryption utilities.
 * Uses native browser APIs: Compression Streams API, WebCrypto API.
 */

import { jsonBody, safeJsonParse, } from "./alpine/json";
import {
  type BrowserContentEncoding,
  browserDecodeContent,
  tryBrotliCompress,
  tryGzipCompress,
} from "./browser-compress";
import { browserDecryptContent, browserEncryptContent, } from "./browser-crypto";
import { stringToUint8Array, uint8ArrayToBase64, } from "./compress-codecs";

export type { BrowserContentEncoding, BrowserEncodeResult, } from "./browser-compress";
export { browserDecodeContent, browserEncodeContent, } from "./browser-compress";
export type { BrowserEncryptResult, } from "./browser-crypto";
export {
  browserDecryptContent,
  browserEncryptContent,
  browserExportKey,
  browserGenerateKey,
  browserImportKey,
} from "./browser-crypto";
export type { BrowserUUIDv7Options, } from "./browser-uuid";
export { browserRandomUUIDv7, isUUIDv7, } from "./browser-uuid";

/** */
export interface BrowserEncryptedPayload {
  enc: string;
  nonce: string;
  algo: "aes-256-gcm";
  comp: boolean;
  compAlgo?: string;
  key_id: string;
}

/**
 * Write pipeline: plaintext → compress → encrypt → EncryptedPayload JSON.
 * Matches server-side crypto/pipeline.ts shape.
 * @param plaintext
 * @param key
 * @param keyId
 * @param threshold
 * @returns {Promise<string>}
 */
export async function browserCompressThenEncrypt(
  plaintext: string,
  key: CryptoKey,
  keyId: string,
  threshold = 128,
): Promise<string> {
  let compressed = "";
  let compAlgo: string | undefined;
  let didCompress = false;

  if (plaintext.length >= threshold) {
    const uint8 = stringToUint8Array(plaintext,);
    const algos = ["gzip", "brotli", "zstd",] as const;
    for (const algo of algos) {
      let result: Uint8Array | null = null;
      if (algo === "gzip") { result = await tryGzipCompress(uint8,); }
      else if (algo === "brotli") { result = await tryBrotliCompress(uint8,); }

      if (result && result.length < uint8.length) {
        compressed = uint8ArrayToBase64(result,);
        compAlgo = algo;
        didCompress = true;
        break;
      }
    }
  }

  const dataToEncrypt = didCompress ? compressed : plaintext;
  const { ciphertext, nonce, } = await browserEncryptContent(dataToEncrypt, key,);

  const payload: BrowserEncryptedPayload = {
    enc: ciphertext,
    nonce,
    algo: "aes-256-gcm",
    comp: didCompress,
    compAlgo: didCompress ? compAlgo : undefined,
    key_id: keyId,
  };

  return jsonBody(payload,);
}

/**
 * Read pipeline: EncryptedPayload JSON → decrypt → decompress → plaintext.
 * Matches server-side crypto/pipeline.ts decryptThenDecompress.
 * @param stored
 * @param key
 * @throws {Error}
 * @throws {Error}
 * @returns {Promise<string>}
 */
export async function browserDecryptThenDecompress(stored: string, key: CryptoKey,): Promise<string> {
  const result = safeJsonParse<BrowserEncryptedPayload>(stored,);
  if (!result.ok) { throw new Error("Malformed encrypted payload",); }
  const payload = result.value;
  if (!payload.enc || !payload.nonce || !payload.algo) {
    throw new Error("Malformed encrypted payload",);
  }

  const plaintext = await browserDecryptContent(payload.enc, payload.nonce, key,);
  if (!payload.comp) { return plaintext; }
  return browserDecodeContent(plaintext, (payload.compAlgo ?? "gzip") as BrowserContentEncoding,);
}

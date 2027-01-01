// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { base64ToUint8Array, stringToUint8Array, uint8ArrayToBase64, uint8ArrayToString, } from "./compress-codecs";

/** */
export interface BrowserEncryptResult {
  ciphertext: string;
  nonce: string;
  algorithm: "aes-256-gcm";
}

/**
 * @param plaintext
 * @param key
 * @throws {Error}
 * @returns {Promise<BrowserEncryptResult>}
 */
export async function browserEncryptContent(
  plaintext: string,
  key: CryptoKey,
): Promise<BrowserEncryptResult> {
  if (!plaintext) { throw new Error("Cannot encrypt empty content",); }
  const data = stringToUint8Array(plaintext,);
  const nonce = crypto.getRandomValues(new Uint8Array(12,),);
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, },
    key,
    data as Uint8Array<ArrayBuffer>,
  );

  return {
    ciphertext: uint8ArrayToBase64(new Uint8Array(encrypted,),),
    nonce: uint8ArrayToBase64(nonce,),
    algorithm: "aes-256-gcm",
  };
}

/**
 * @param ciphertext
 * @param nonce
 * @param key
 * @throws {Error}
 * @returns {Promise<string>}
 */
export async function browserDecryptContent(
  ciphertext: string,
  nonce: string,
  key: CryptoKey,
): Promise<string> {
  if (!ciphertext || !nonce) { throw new Error("Missing ciphertext or nonce",); }
  const encryptedData = base64ToUint8Array(ciphertext,);
  const nonceData = base64ToUint8Array(nonce,);
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: nonceData as Uint8Array<ArrayBuffer>, },
    key,
    encryptedData as Uint8Array<ArrayBuffer>,
  );

  return uint8ArrayToString(new Uint8Array(decrypted,),);
}

/**
 * @param base64Key
 * @returns {Promise<CryptoKey>}
 */
export async function browserImportKey(base64Key: string,): Promise<CryptoKey> {
  const keyData = base64ToUint8Array(base64Key,);
  return crypto.subtle.importKey(
    "raw",
    keyData as Uint8Array<ArrayBuffer>,
    { name: "AES-GCM", length: 256, },
    false,
    ["encrypt", "decrypt",],
  );
}

/**
 * @param key
 * @returns {Promise<string>}
 */
export async function browserExportKey(key: CryptoKey,): Promise<string> {
  const buffer = await crypto.subtle.exportKey("raw", key,);
  return uint8ArrayToBase64(new Uint8Array(buffer,),);
}

/**
 * @returns {Promise<CryptoKey>}
 */
export function browserGenerateKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: "AES-GCM", length: 256, }, false, ["encrypt", "decrypt",],);
}

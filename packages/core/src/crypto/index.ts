// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Crypto Module — Server-Side Message Encryption
 *
 * Key hierarchy:
 *   SMK (env var) → actor_keys (SMK-encrypted) → chat key (HKDF-derived)
 *
 * Usage (tier-aware):
 *   1. loadSmk(config.encryption) on startup → smk: CryptoKey | null
 *   2. ensureActorKey(db, actorId, smk) when creating actors / logging in
 *   3. encryptAtRest({ database, chatId, plaintext, encryptionLevel, config })
 *      — selects encryption tier (none/standard/private) and returns stored content
 *   4. decryptAtRest({ database, chatId, storedContent, encryptionLevel })
 *      — decrypts content based on the chat's tier
 *
 * Direct pipeline (low-level):
 *   compressThenEncrypt(plaintext, chatKey, keyId, config) → stored JSON
 *   decryptThenDecompress(storedJSON, chatKey) → plaintext
 */

export {
  ensureActorKey,
  generateActorKey,
  getActorKey,
  listActorKeys,
  loadActorKeys,
  revokeActorKey,
} from "./actor-keys";
export type { ActorKeyData, ActorKeyMeta, } from "./actor-keys";
export {
  getAnonymousAvatar,
  getAnonymousDisplayName,
  initAnonymousMode,
  isAnonymousModeEnabled,
} from "./anonymous";
export {
  decryptAssetBlob,
  encryptAssetBlob,
  isEncryptedAsset,
} from "./asset-encryption";
export type { AssetEncryptionResult, } from "./asset-encryption";
export {
  assertChatKeyAvailable,
  assertTierKeyAvailable,
  decryptAtRest,
  encryptAtRest,
  getChatEncryptionLevel,
  needsEncryption,
} from "./at-rest";
export type { AtRestDecryptOpts, AtRestEncryptOpts, AtRestResult, } from "./at-rest";
export { BYOK_KEY_VERSION, decryptValue, deriveUserKek, encryptValue, encryptVersioned, kekAad, } from "./byok";
export {
  deriveChatKey,
  deriveChatKeyForChat,
  getChatParticipantActorIds,
  isLiveChatKeyId,
  validateClientEncryptedPayload,
} from "./chat-keys";
export type { ChatKey, ClientPayloadValidation, } from "./chat-keys";
export { distributeKeysOnJoin, resolveChatKey, rotateKeyOnLeave, } from "./key-distribution";
export {
  findExpiredKeys,
  rotateActorKey,
  runAutoRotation,
  startAutoRotationTimer,
} from "./key-rotation";
export type { RotationResult, RotationSummary, } from "./key-rotation";
export { decryptMessageContent, encryptMessageContent, } from "./message-content";
export type { MessageContentRef, } from "./message-content";
export { compressThenEncrypt, decryptThenDecompress, extractKeyIdFromPayload, isEncryptedPayload, } from "./pipeline";
export type { EncryptedPayload, PipelineConfig, } from "./pipeline";
export { getSmk, initSmk, isEncryptionEnabled, SmkMissingError, } from "./smk";

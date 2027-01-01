// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 279

import type { Kysely, } from "kysely";
import { linkAsset, } from "../../assets/service";
import type { Config, } from "../../config/schema";
import { encodeContent, } from "../../content/encode";
import type { ContentEncoding, } from "../../content/types";
import {
  assertTierKeyAvailable,
  encryptAtRest,
  ensureActorKey,
  getChatEncryptionLevel,
  getSmk,
  isEncryptedPayload,
  isEncryptionEnabled,
  validateClientEncryptedPayload,
} from "../../crypto";
import type { EncryptionLevel, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { withTransaction, } from "../../db/transaction";
import { extractMentionedActorIds, } from "../../group-chat/mention-parser";
import { notifyMention, } from "../../notifications/service";
import { safeJsonStringify, uid, } from "../../utils";
import { BadRequestError, StaleChatKeyError, } from "../http-utils";
import { verifyAttachmentsOwned, } from "./attachment-ownership";
import { log, } from "./helpers";

/** Result of preparing a plaintext message body for durable storage. */
export interface StoredContent {
  storedContent: string;
  contentEncoding: ContentEncoding;
  storedKeyId: string | null;
  /** Plaintext mirrored to `messages.content_plaintext` (migration 068) so FTS5 indexes at-rest-encrypted chats; null for client-pre-encrypted payloads. */
  storedPlaintext: string | null;
}

/**
 * Prepare plaintext message content for storage. Handles three cases:
 * client-pre-encrypted (stored as-is), server-encryption-on (encryptAtRest by
 * chat tier), and unencrypted (gzip large, identity otherwise).
 * @param database
 * @param config
 * @param chatId
 * @param actorId
 * @param plaintext
 * @param chatEncryptionLevel - the chat's tier, already read by a caller
 * storing many messages in one chat; the read is skipped when omitted
 * @returns {Promise<StoredContent>}
 */
export async function prepareContentStorage(
  database: Kysely<DB>,
  config: Config,
  chatId: string,
  actorId: string,
  plaintext: string,
  chatEncryptionLevel?: EncryptionLevel,
): Promise<StoredContent> {
  if (isEncryptedPayload(plaintext,)) {
    // The key id in the envelope is CLIENT supplied. It must name a LIVE key
    // of THIS chat, and the payload must decrypt under it: an unvalidated id
    // — or a live id carrying ciphertext nobody can read — reached
    // `messages.key_id`, and such a row wedged `rotateKeyOnLeave` forever
    // (BE-1).
    const check = await validateClientEncryptedPayload(database, chatId, plaintext,);
    if (!check.ok) {
      throw check.stale
        ? new StaleChatKeyError(check.reason,)
        : new BadRequestError(check.reason,);
    }

    log().debug("Client pre-encrypted content detected", { keyId: check.keyId, },);
    return {
      storedContent: plaintext,
      contentEncoding: "identity",
      storedKeyId: check.keyId,
      storedPlaintext: null,
    };
  }

  const encryptionLevel = chatEncryptionLevel ?? await getChatEncryptionLevel(database, chatId,);
  if (!isEncryptionEnabled()) { assertTierKeyAvailable(encryptionLevel,); }
  if (isEncryptionEnabled()) {
    const smk = getSmk() ?? undefined;
    if (smk) { await ensureActorKey({ database, actorId, smk, },); }
    const result = await encryptAtRest({
      database,
      chatId,
      plaintext,
      encryptionLevel,
      config: {
        threshold: config.encryption.compressThreshold,
        algorithm: config.encryption.compressAlgorithm,
      },
    },);

    return {
      storedContent: result.storedContent,
      contentEncoding: "identity",
      storedKeyId: result.keyId,
      storedPlaintext: plaintext,
    };
  }

  const LARGE_CONTENT_THRESHOLD = 10_240;
  if (plaintext.length > LARGE_CONTENT_THRESHOLD) {
    const encoded = encodeContent(plaintext, "gzip",);
    return {
      storedContent: encoded.encoded,
      contentEncoding: encoded.encoding,
      storedKeyId: null,
      storedPlaintext: plaintext,
    };
  }

  return { storedContent: plaintext, contentEncoding: "identity", storedKeyId: null, storedPlaintext: plaintext, };
}

/**
 * Link uploaded assets to the freshly-created message and persist the JSON.
 * @param database
 * @param messageId
 * @param attachments
 * @param ownerId
 * @returns {Promise<void>}
 */
export async function attachMessageAttachments(
  database: Kysely<DB>,
  messageId: string,
  attachments: { assetId: string; order?: number; caption?: string; label?: string }[],
  ownerId: string,
): Promise<void> {
  await withTransaction(database, async (trx,) => {
    await attachMessageAttachmentsInTransaction(trx, messageId, attachments, ownerId,);
  },);
}

async function attachMessageAttachmentsInTransaction(
  database: Kysely<DB>,
  messageId: string,
  attachments: { assetId: string; order?: number; caption?: string; label?: string }[],
  ownerId: string,
): Promise<void> {
  await verifyAttachmentsOwned(database, attachments, ownerId,);

  const attachData: { assetId: string; order: number; caption: string; label: string }[] = [];
  for (const [i, a,] of attachments.entries()) {
    await linkAsset({
      database,
      assetId: a.assetId,
      link: { entityType: "message", entityId: messageId, label: a.label ?? "message-attachment", },
    },);

    attachData.push({
      assetId: a.assetId,
      order: a.order ?? i,
      caption: a.caption ?? "",
      label: a.label ?? "message-attachment",
    },);
  }

  await database
    .updateTable("messages",)
    .set({
      attachments: (() => {
        const r = safeJsonStringify(attachData,);
        return r.ok ? r.value : "[]";
      })(),
    },)
    .where("id", "=", messageId,)
    .execute();
}

/** Per-actor persist + notify result counts returned to callers. */
export interface MentionPersistResult {
  /** Total mention rows successfully inserted into `chat_mentions`. */
  persisted: number;
  /** Total mention notifications successfully dispatched. */
  notified: number;
  /** Count of actors whose insert OR notification failed. */
  failed: number;
}

/**
 * Record @mentions for the message and fire the mention notification.
 * @param database
 * @param chatId
 * @param senderId
 * @param messageId
 * @param filteredContent
 * @throws {Error}
 * @returns {Promise<MentionPersistResult>}
 */
export async function persistMentions(
  database: Kysely<DB>,
  chatId: string,
  senderId: string,
  messageId: string,
  filteredContent: string,
): Promise<MentionPersistResult> {
  const result: MentionPersistResult = { persisted: 0, notified: 0, failed: 0, };
  const participants = await database
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .select(["chat_participants.actor_id", "actors.display_name",],)
    .where("chat_participants.chat_id", "=", chatId,)
    .execute();

  const mentionedActorIds = extractMentionedActorIds(
    filteredContent,
    Array.from(participants, (p,) => ({ actorId: p.actor_id, displayName: p.display_name, }),),
  );

  if (mentionedActorIds.length === 0) { return result; }

  // Persist per-actor mention rows. Aggregate results so callers see counts.
  const insertOutcomes = await Promise.allSettled(
    mentionedActorIds.map(async (actorId,) => {
      try {
        await database
          .insertInto("chat_mentions",)
          .values({ id: uid(), message_id: messageId, actor_id: actorId, },)
          .execute();

        return actorId;
      } catch (err) {
        log().warn("persistMentions: insert failed", { chatId, actorId, err, },);
        throw err;
      }
    },),
  );

  // A duplicate-insert is benign (same actor mentioned twice in one message);
  // we treat any other failure as a real error.
  const persistedActorIds: string[] = [];
  for (const [i, outcome,] of insertOutcomes.entries()) {
    const actorId = mentionedActorIds[i]!;
    if (outcome.status === "fulfilled") {
      result.persisted++;
      persistedActorIds.push(actorId,);
    } else if (!isBenignMentionInsertError(outcome.reason,)) {
      result.failed++;
    } else {
      // Duplicate — count as persisted (the row already exists).
      result.persisted++;
      persistedActorIds.push(actorId,);
    }
  }

  // Fire notifications for actors whose mention row actually persisted.
  if (persistedActorIds.length === 0) { return result; }

  try {
    // Only the recipients that actually got a notification count as
    // notified - a mentioned participant without a user account (an AI
    // character) has no notification recipient.
    const notified = await notifyMention(database, {
      chatId,
      senderId,
      mentionedActorIds: persistedActorIds,
      messageId,
    },);

    result.notified = notified;
  } catch (err) {
    log().warn("persistMentions: notifyMention failed", { chatId, senderId, err, },);
    result.failed += persistedActorIds.length;
  }

  return result;
}

/**
 * True when the error is a unique-constraint violation (already-inserted row).
 * @param err
 */
function isBenignMentionInsertError(err: unknown,): boolean {
  if (err === null || typeof err !== "object") { return false; }
  const message = (err as { message?: unknown }).message;
  return typeof message === "string" && /unique|constraint/i.test(message,);
}

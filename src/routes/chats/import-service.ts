// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Persist a normalized chat import: resolve speakers to actors, create the
 * chat (owned by the caller), then store every message in file order.
 *
 * Lives in the route layer because content storage reuses
 * {@link prepareContentStorage} from the messages route module.
 */
import { type Kysely, sql, } from "kysely";
import type {
  ImportChatResult,
  ImportedChat,
  ImportedMessage,
} from "../../chat/import/types";
import { createChat, } from "../../chat/service";
import type { Config, } from "../../config/schema";
import {
  MessageContentFormat,
  MessageContentType,
  MessageStatus,
} from "../../db/enums";
import type { DB, } from "../../db/schema";
import { uid, } from "../../utils";
import { prepareContentStorage, } from "../messages/post";

/** Inputs for one chat import. */
export interface ImportChatParams {
  database: Kysely<DB>;
  config: Config;
  /** The authenticated caller; the chat and every created actor belong to it. */
  userId: string;
  imported: ImportedChat;
}

/**
 * Find a character actor the caller owns by display name, or create one.
 *
 * Names match case-insensitively. Ownership scoping keeps two users'
 * same-named characters apart.
 * @param database
 * @param userId - owner of the imported chat
 * @param name - speaker display name from the file
 * @returns the actor id
 */
async function resolveCharacterActor(
  database: Kysely<DB>,
  userId: string,
  name: string,
): Promise<string> {
  const displayName = name.trim() === "" ? "Imported Character" : name.trim();
  const existing = await database
    .selectFrom("actors",)
    .select("id",)
    .where("actor_type", "=", "character",)
    .where(sql<boolean>`lower(display_name) = lower(${displayName})`,)
    .where((eb,) => eb.or([eb("owner_id", "=", userId,), eb("user_id", "=", userId,),],))
    .orderBy("created_at", "asc",)
    .executeTakeFirst();

  if (existing) { return existing.id; }

  const id = uid();
  await database
    .insertInto("actors",)
    .values({
      id,
      actor_type: "character",
      display_name: displayName,
      user_id: userId,
      owner_id: userId,
      agent_type: "ai",
    },)
    .execute();

  return id;
}

/**
 * Import one normalized chat for the caller.
 *
 * File-supplied ids and ownership are ignored: the chat is created for
 * `userId`, and character speakers resolve to actors that user owns.
 * @param params - database, config, caller and the normalized chat
 * @returns the created chat's id plus import counts
 */
export async function importChat({
  database,
  config,
  userId,
  imported,
}: ImportChatParams,): Promise<ImportChatResult> {
  const actorBySpeaker = new Map<string, string>();
  for (const message of imported.messages) {
    if (message.isUser) { continue; }
    const key = message.speaker.trim().toLowerCase();
    if (actorBySpeaker.has(key,)) { continue; }
    actorBySpeaker.set(key, await resolveCharacterActor(database, userId, message.speaker,),);
  }

  const chatId = await createChat(database, {
    name: imported.name,
    type: imported.type,
    mode: imported.mode,
    createdBy: userId,
    participantIds: [...new Set(actorBySpeaker.values(),),],
    visibility: imported.visibility,
  },);

  for (const message of imported.messages) {
    await storeImportedMessage({ database, config, chatId, userId, message, actorBySpeaker, },);
  }

  return {
    chatId,
    name: imported.name,
    format: imported.format,
    imported: imported.messages.length,
    skipped: imported.skipped,
    warnings: imported.warnings,
  };
}

/** Store one imported message with the chat's at-rest encryption tier. */
async function storeImportedMessage({
  database,
  config,
  chatId,
  userId,
  message,
  actorBySpeaker,
}: {
  database: Kysely<DB>;
  config: Config;
  chatId: string;
  userId: string;
  message: ImportedMessage;
  actorBySpeaker: Map<string, string>;
},): Promise<void> {
  const actorId = message.isUser
    ? userId
    : (actorBySpeaker.get(message.speaker.trim().toLowerCase(),) ?? userId);

  const stored = await prepareContentStorage(database, config, chatId, actorId, message.content,);

  await database
    .insertInto("messages",)
    .values({
      id: uid(),
      chat_id: chatId,
      actor_id: actorId,
      parent_id: null,
      role: message.role,
      content: stored.storedContent,
      key_id: stored.storedKeyId,
      content_plaintext: stored.storedPlaintext,
      content_type: MessageContentType.Text,
      content_format: MessageContentFormat.Markdown,
      content_encoding: stored.contentEncoding,
      status: MessageStatus.Confirmed,
      visibility: message.visibility,
      created_at: message.createdAt,
    },)
    .execute();
}

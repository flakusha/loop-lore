// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 265
// Cohesive persistence: speaker resolution, chat creation and ordered message storage are one import transaction shape.

/**
 * Persist a normalized chat import: resolve speakers to actors, create the
 * chat (owned by the caller), then store every message in file order.
 *
 * Lives in the route layer because content storage reuses
 * {@link prepareContentStorage} from the messages route module.
 */
import { type Insertable, type Kysely, sql, } from "kysely";
import type {
  ImportChatResult,
  ImportedChat,
  ImportedMessage,
} from "../../chat/import/types";
import { createChat, } from "../../chat/service";
import type { Config, } from "../../config/schema";
import { getChatEncryptionLevel, } from "../../crypto";
import {
  type EncryptionLevel,
  MessageContentFormat,
  MessageContentType,
  MessageStatus,
} from "../../db/enums";
import type { DB, } from "../../db/schema";
import { withTransaction, } from "../../db/transaction";
import { uid, } from "../../utils";
import { prepareContentStorage, } from "../messages/post";
import { type AttachmentMeta, restoreAttachments, } from "./import-attachments";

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
  return await withTransaction(database, async (trx,) => {
    const actorBySpeaker = new Map<string, string>();
    for (const message of imported.messages) {
      if (message.isUser) { continue; }
      const key = message.speaker.trim().toLowerCase();
      if (actorBySpeaker.has(key,)) { continue; }
      actorBySpeaker.set(key, await resolveCharacterActor(trx, userId, message.speaker,),);
    }

    const chatId = await createChat(trx, {
      name: imported.name,
      type: imported.type,
      mode: imported.mode,
      createdBy: userId,
      participantIds: [...new Set(actorBySpeaker.values(),),],
      visibility: imported.visibility,
      authorNote: imported.authorNote?.trim() || null,
      createdAt: imported.createdAt ?? undefined,
    },);

    // The import targets one chat: read its encryption tier once instead of
    // once per message inside prepareContentStorage.
    const chatEncryptionLevel = await getChatEncryptionLevel(trx, chatId,);
    const warnings = [...imported.warnings,];
    const idBySource = new Map<string, string>();
    let unresolvedParents = 0;
    let unrestoredAttachments = 0;
    const requestedAssetIds = [
      ...new Set(
        imported.messages.flatMap((message,) => (message.attachments ?? []).map((a,) => a.assetId)),
      ),
    ];

    const ownedAssetIds = new Set(
      requestedAssetIds.length === 0 ? [] : (await trx.selectFrom("assets",).select("id",)
        .where("id", "in", requestedAssetIds,)
        .where("owner_id", "=", userId,)
        .execute()).map((row,) => row.id),
    );

    const messageRows: Insertable<DB["messages"]>[] = [];
    const attachmentWork: { messageId: string; attachments: AttachmentMeta[] }[] = [];
    for (const message of imported.messages) {
      const id = uid();
      const parentId = message.parentId ? idBySource.get(message.parentId,) ?? null : null;
      if (message.parentId && parentId === null) { unresolvedParents += 1; }
      messageRows.push(
        await buildImportedMessageRow({
          database: trx,
          config,
          chatId,
          userId,
          message,
          actorBySpeaker,
          id,
          parentId,
          chatEncryptionLevel,
        },),
      );

      attachmentWork.push({ messageId: id, attachments: message.attachments ?? [], },);

      if (message.sourceId) { idBySource.set(message.sourceId, id,); }
    }

    for (let i = 0; i < messageRows.length; i += MESSAGE_INSERT_CHUNK) {
      await trx.insertInto("messages",).values(messageRows.slice(i, i + MESSAGE_INSERT_CHUNK,),).execute();
    }

    unrestoredAttachments += await restoreAttachments(trx, attachmentWork, ownedAssetIds,);

    if (unresolvedParents > 0) {
      warnings.push(`${unresolvedParents} parent message link(s) could not be preserved.`,);
    }

    if (unrestoredAttachments > 0) {
      warnings.push(`${unrestoredAttachments} attachment(s) could not be restored (asset missing or not owned).`,);
    }

    return {
      chatId,
      name: imported.name,
      format: imported.format,
      imported: imported.messages.length,
      skipped: imported.skipped,
      warnings,
      sourceMessageIdToMessageId: Object.fromEntries(idBySource,),
    };
  },);
}

/**
 * Rows per multi-row message insert. 16 bound columns × 500 rows stays well
 * under SQLite's bind-variable limit and matches the repo's 500-id batch policy.
 */
const MESSAGE_INSERT_CHUNK = 500;

/** Build one imported message row with the chat's at-rest encryption tier. */
async function buildImportedMessageRow({
  database,
  config,
  chatId,
  userId,
  message,
  actorBySpeaker,
  id,
  parentId,
  chatEncryptionLevel,
}: {
  database: Kysely<DB>;
  config: Config;
  chatId: string;
  userId: string;
  message: ImportedMessage;
  actorBySpeaker: Map<string, string>;
  id: string;
  parentId: string | null;
  chatEncryptionLevel: EncryptionLevel;
},): Promise<Insertable<DB["messages"]>> {
  const actorId = message.isUser
    ? userId
    : (actorBySpeaker.get(message.speaker.trim().toLowerCase(),) ?? userId);

  const stored = await prepareContentStorage(
    database,
    config,
    chatId,
    actorId,
    message.content,
    chatEncryptionLevel,
  );

  return {
    id,
    chat_id: chatId,
    actor_id: actorId,
    parent_id: parentId,
    role: message.role,
    content: stored.storedContent,
    key_id: stored.storedKeyId,
    content_plaintext: stored.storedPlaintext,
    content_type: MessageContentType.Text,
    content_format: MessageContentFormat.Markdown,
    content_encoding: stored.contentEncoding,
    model_id: message.modelId ?? null,
    token_count_total: message.tokenCount ?? null,
    status: MessageStatus.Confirmed,
    visibility: message.visibility,
    created_at: message.createdAt,
  };
}

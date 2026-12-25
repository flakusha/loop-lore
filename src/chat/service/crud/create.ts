// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import { assertTierKeyAvailable, } from "../../../crypto/at-rest";
import { DEFAULT_ENCRYPTION_LEVEL, } from "../../../db/enums";
import type { DB, } from "../../../db/schema";
import { withTransaction, } from "../../../db/transaction";
import { emitPluginEvent, } from "../../../plugins/event-bus";
import { registry, } from "../../../plugins/registry";
import { jsonStringifyOr, } from "../../../utils";
import type { CreateChatParams, } from "../types";

/**
 * Deduplicate the requested participants: the creator is already inserted as
 * the owner row, and a repeated id would collide on the
 * `(chat_id, actor_id)` primary key.
 * @param participantIds - Ids requested by the caller
 * @param createdBy - Id of the chat creator (already inserted as owner)
 * @returns The unique participant ids, excluding the creator
 */
function dedupeParticipantIds(participantIds: string[] | undefined, createdBy: string,): string[] {
  if (!participantIds?.length) { return []; }
  const seen = new Set<string>([createdBy,],);
  const unique: string[] = [];
  for (const id of participantIds) {
    if (seen.has(id,)) { continue; }
    seen.add(id,);
    unique.push(id,);
  }

  return unique;
}

/**
 * Create a new chat with owner and optional participants.
 *
 * Every write runs in one transaction, so a failing participant insert rolls
 * the whole chat back instead of leaving a half-created chat behind. The
 * `chat.created` plugin event is emitted once the writes complete — after the
 * commit when `createChat` owns the transaction, but before the caller's
 * commit when the caller supplies an ambient transaction.
 * @param database
 * @param params
 * @returns The new chat ID
 * A chat at the default `standard` tier needs the server master key, so it is
 * refused before any row is written when the key is not loaded.
 * @throws {SmkMissingError} When the tier needs the server master key and it is not loaded
 * @throws When any write fails (the transaction is rolled back)
 */
export async function createChat(
  database: Kysely<DB>,
  params: CreateChatParams,
): Promise<string> {
  const encryptionLevel = params.encryptionLevel ?? DEFAULT_ENCRYPTION_LEVEL;
  assertTierKeyAvailable(encryptionLevel,);
  const newChatId = crypto.randomUUID();
  const { materializeCreatorOwnerRow, } = await import("../owners-core");
  const participantIds = dedupeParticipantIds(params.participantIds, params.createdBy,);

  await withTransaction(database, async (trx,) => {
    await trx
      .insertInto("chats",)
      .values({
        id: newChatId,
        name: params.name,
        type: (params.type as never) ?? "direct",
        mode: (params.mode as never) ?? "direct",
        created_by: params.createdBy,
        world_id: params.worldId ?? null,
        current_location_id: params.currentLocationId ?? null,
        turn_strategy: (params.turnStrategy as never) ?? null,
        gm_config: params.gmConfig !== undefined || params.renderingOverride !== undefined
          ? jsonStringifyOr({
            ...(typeof params.gmConfig === "object" && params.gmConfig !== null ? params.gmConfig : {}),
            renderingOverride: params.renderingOverride ?? null,
          },)
          : null,
        template_id: params.templateId ?? null,
        parent_chat_id: params.parentChatId ?? null,
        visibility: params.visibility ?? "private",
        encryption_level: encryptionLevel,
        purpose: params.purpose ?? null,
        max_turns: params.maxTurns ?? null,
        auto_advance: params.autoAdvance ?? null,
        prompt_override: params.promptOverride ?? null,
        author_note: params.authorNote ?? null,
        // ponytail: undefined omits the column so the DB default applies;
        // only the chat importer passes an explicit timestamp.
        created_at: params.createdAt ?? undefined,
      },)
      .execute();

    // Add owner
    await trx
      .insertInto("chat_participants",)
      .values({
        chat_id: newChatId,
        actor_id: params.createdBy,
        role_in_chat: "owner",
        talkativity: params.talkativity ?? undefined,
      },)
      .execute();

    // Seed the owners set (epic-chat-multi-ownership): every chat is born with
    // exactly one chat_owners row — its creator. `chats.created_by` stays the
    // frozen creator record and is never mutated again.
    await materializeCreatorOwnerRow(trx, newChatId, params.createdBy,);

    // Add additional participants. A duplicate primary key is skipped by the
    // database (`ON CONFLICT DO NOTHING`); every other error — an unknown
    // actor id violating the `chat_participants.actor_id` foreign key, for
    // instance — propagates and rolls the whole chat back.
    for (const actorId of participantIds) {
      await trx
        .insertInto("chat_participants",)
        .values({
          chat_id: newChatId,
          actor_id: actorId,
          role_in_chat: "member",
          // Seed the chat-level talkativity (the variant default) so every
          // participant of a variant chat shares it instead of falling back
          // to the column default.
          talkativity: params.talkativity ?? undefined,
        },)
        .onConflict((oc,) => oc.doNothing())
        .execute();
    }

    // Carry participant memories into the new chat. Mirrors the migrateChat
    // semantic: duplicate the selected source memories with source_chat_id set
    // to the new chat so the injected context is scoped to this chat.
    if (params.memoryCarry && params.memoryCarry !== "fresh" && params.participantIds?.[0]) {
      const sourceActorId = params.participantIds[0];
      const selectiveIds = params.memoryCarry === "selective" && params.memoryCarryIds?.length
        ? params.memoryCarryIds
        : undefined;

      const selections = await trx
        .selectFrom("actor_memories",)
        .select([
          "id",
          "actor_id",
          "source_chat_id",
          "memory_type",
          "content",
          "importance",
          "emotion_impact",
          "last_accessed_at",
          "created_at",
          "source_message_id",
          "context",
          "world_id",
          "user_id",
        ],)
        .where("actor_id", "=", sourceActorId,)
        .$if(!!selectiveIds?.length, (qb,) => qb.where("id", "in", selectiveIds as string[],),)
        .execute();

      for (const m of selections) {
        await trx
          .insertInto("actor_memories",)
          .values({
            id: crypto.randomUUID(),
            actor_id: m.actor_id,
            source_chat_id: newChatId,
            memory_type: m.memory_type,
            content: m.content,
            importance: m.importance,
            emotion_impact: m.emotion_impact,
            last_accessed_at: m.last_accessed_at,
            created_at: m.created_at,
            source_message_id: m.source_message_id,
            context: m.context,
            world_id: m.world_id,
            user_id: m.user_id,
          },)
          .execute();
      }
    }
  },);

  // FEAT-048: fan chat.created out to registered plugin event handlers.
  // Errors are isolated per-handler by the EventBus dispatcher; we do not
  // await failures so plugin bugs cannot block chat creation.
  await emitPluginEvent(
    registry.getAllEventHandlers(),
    "chat.created",
    { chatId: newChatId, createdBy: params.createdBy, name: params.name, type: params.type ?? "direct", },
  );

  return newChatId;
}

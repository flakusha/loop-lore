// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { resolveGreeting, } from "../../characters/greetings";
import {
  MessageContentFormat,
  MessageContentType,
  MessageRole,
} from "../../db/enums";
import { isLlmGenerationConfigured, triggerAutoGeneration, } from "../../generation/auto-gen";
import { getLogger, } from "../../logger";
import { uid, } from "../../utils";
import { prepareContentStorage, } from "../messages/post";
import type { HandlerOpts, } from "./types";

/**
 * Seed each character participant's greeting as the first message(s) of a
 * new chat. Greetings go through the same store boundary as a posted
 * message: sealed for a `standard` chat instead of landing as the one
 * plaintext row in it.
 *
 * Runs on the caller's handle: pass the ambient transaction so the caller
 * can make chat creation + greeting seeding atomic. Returns whether the
 * caller should trigger auto-generation AFTER its transaction commits —
 * the generator reads the chat row, so it must never observe the
 * uncommitted state from inside the transaction.
 * @param database
 * @param chatId
 * @param body
 * @param body.participantIds
 * @param body.greetingIndex
 * @param opts
 * @param _userId
 * @returns True when no greeting was seeded for a participant chat (auto-gen candidate)
 */
export async function seedWelcomeMessages(
  database: HandlerOpts["database"],
  chatId: string,
  body: { participantIds?: string[]; greetingIndex?: number },
  opts: HandlerOpts,
  _userId: string,
): Promise<boolean> {
  const characterActors = await database
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .select(["chat_participants.actor_id", "actors.welcome_message", "actors.alternate_greetings",],)
    .where("chat_participants.chat_id", "=", chatId,)
    .where("actors.welcome_message", "is not", null,)
    .execute();

  for (const actor of characterActors) {
    const stored = await prepareContentStorage(
      database,
      opts.config,
      chatId,
      actor.actor_id,
      resolveGreeting(actor.alternate_greetings, actor.welcome_message!, body.greetingIndex,),
    );

    await database
      .insertInto("messages",)
      .values({
        id: uid(),
        chat_id: chatId,
        actor_id: actor.actor_id,
        parent_id: null,
        role: MessageRole.Character,
        content: stored.storedContent,
        key_id: stored.storedKeyId,
        content_plaintext: stored.storedPlaintext,
        content_type: MessageContentType.Text,
        content_format: MessageContentFormat.Markdown,
        content_encoding: stored.contentEncoding,
        status: "confirmed",
        visibility: "visible",
      },)
      .execute();
  }

  return characterActors.length === 0 && !!body.participantIds?.length;
}

/**
 * Fire-and-forget auto-generation for a freshly created chat with no
 * greeting. Callers must invoke this only AFTER the creating transaction
 * has committed, so the generator never reads uncommitted rows.
 * @param opts
 * @param chatId
 * @param userId
 */
export function triggerWelcomeAutoGeneration(
  opts: HandlerOpts,
  chatId: string,
  userId: string,
): void {
  const { database: db, config, } = opts;
  if (!isLlmGenerationConfigured(config,)) { return; }
  void triggerAutoGeneration({ database: db, config, chatId, parentMessageId: null, userId, },).catch(
    (error: unknown,) => {
      // Fire-and-forget: surface failures via the structured logger instead
      // of emitting an unhandled-rejection warning at runtime.
      getLogger().child({ module: "chats", },).error(`triggerAutoGeneration failed: ${String(error,)}`, undefined, {
        chatId,
      },);
    },
  );
}

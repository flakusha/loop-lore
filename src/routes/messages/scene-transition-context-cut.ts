// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Context cut handling for scene transitions: promotes visible chat history
 * to memories (best-effort) and records the resulting transition.
 *
 * Split from handle-scene-transitions.ts to stay under the 250L file-size gate.
 */
import type { Kysely, } from "kysely";
import {
  createTransition,
  type MessageRef,
  promoteMessagesToMemories,
  selectMessagesForPromotion,
} from "../../chat";
import { estimateTokens, } from "../../chat/token-utils";
import type { TransitionSource, } from "../../chat/types/transitions";
import { MessageVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { toErrorMessage, } from "../../utils";
import { log, } from "./helpers";

/**
 * Handle a context cut: promote qualifying history to memories and record
 * the transition event. Promotion failures are logged and degrade to an
 * empty promoted list rather than throwing.
 * @param database
 * @param chatId
 * @param actorId
 * @param effectiveContent
 * @param transitionSource
 * @throws {Error}
 * @throws {Error}
 * @throws {Error}
 * @returns {Promise<void>}
 */
export async function applyContextCut(
  database: Kysely<DB>,
  chatId: string,
  actorId: string,
  effectiveContent: string,
  transitionSource: TransitionSource,
): Promise<void> {
  let promotedMemoryIds: string[] = [];
  try {
    const [
      promotionCandidatesResult,
      chatCtxResult,
      participantsResult,
    ] = await Promise.allSettled([
      database
        .selectFrom("messages",)
        .select(["id", "role", "content", "content_plaintext", "key_id", "created_at",],)
        .where("chat_id", "=", chatId,)
        .where("visibility", "=", "visible",)
        .orderBy("created_at", "asc",)
        .execute(),
      database
        .selectFrom("chats",)
        .select(["context_max_tokens", "world_id",],)
        .where("id", "=", chatId,)
        .executeTakeFirst(),
      database
        .selectFrom("chat_participants",)
        .select(["actor_id",],)
        .where("chat_id", "=", chatId,)
        .execute(),
    ],);

    if (promotionCandidatesResult.status !== "fulfilled") { throw promotionCandidatesResult.reason; }
    if (chatCtxResult.status !== "fulfilled") { throw chatCtxResult.reason; }
    if (participantsResult.status !== "fulfilled") { throw participantsResult.reason; }
    const promotionCandidates = promotionCandidatesResult.value;
    const chatCtx = chatCtxResult.value;
    const participants = participantsResult.value;

    // Plaintext-mirror rule (same as `memory/extraction-burst.ts`): for
    // encrypt-at-rest / compressed chats `messages.content` is ciphertext —
    // promote the plaintext mirror and skip rows that have no mirror.
    const messageRefs: MessageRef[] = Array.from(promotionCandidates, (m,) => {
      if (m.key_id && !m.content_plaintext) { return null; }
      const content = m.content_plaintext ?? m.content ?? "";
      const ref: MessageRef = {
        messageId: m.id,
        role: m.role,
        content,
        tokenCount: estimateTokens(content,),
        createdAt: m.created_at,
      };

      return ref;
    },).filter((m,): m is MessageRef => m !== null);

    const maxTokens = chatCtx?.context_max_tokens ?? 4000;
    // The same pure selection the promotion pipeline runs below, so exactly
    // the rows it considered are the ones hidden afterwards.
    const promotedMessageIds = selectMessagesForPromotion(messageRefs, maxTokens,);
    promotedMemoryIds = await promoteMessagesToMemories(database, {
      messages: messageRefs,
      maxTokens,
      actorId: actorId ?? "",
      chatId,
      worldId: chatCtx?.world_id ?? null,
      participantIds: Array.from(participants, (p,) => p.actor_id,),
    },);

    // A context cut must actually shrink the window (CM-context-cut-no-cut):
    // the promoted rows now live as memories, so hide them from the prompt
    // history. `auto_hidden` keeps them out of the chat-history section
    // (visible-only filter) without destroying them. Runs only after a
    // successful promotion - a failed promotion leaves history intact.
    if (promotedMessageIds.length > 0) {
      await database
        .updateTable("messages",)
        .set({ visibility: MessageVisibility.AutoHidden, },)
        .where("id", "in", promotedMessageIds,)
        .execute();
    }
  } catch (error) {
    log().warn("Context cut memory promotion failed", {
      chatId,
      actorId,
      error: toErrorMessage(error,),
    },);
  }

  const transition = createTransition({
    actorId,
    narration: `Context cut: ${effectiveContent.slice(0, 100,)}`,
    promotedMemoryIds,
  },);

  log().info("Context cut transition detected", {
    chatId,
    actorId,
    transitionType: "context_cut",
    source: transitionSource,
    promotedMemoryCount: promotedMemoryIds.length,
    transition,
  },);
}

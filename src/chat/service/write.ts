// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Message write operations: variant regeneration.
 *
 * selectVariant, deleteMessage, editMessage removed 2026-08-14 —
 * routes implement these inline; see git history for prior implementations.
 */
import type { Kysely, } from "kysely";
import { MessageStatus, MessageVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { assertValidWrite, } from "../../db/validators/enforce";
import { emitPluginEvent, } from "../../plugins/event-bus";
import { registry, } from "../../plugins/registry";
import { can, } from "../../users/permissions";
import { isChatOwner, } from "./owners-core";
import type {
  RegenerateVariantParams,
  RegenerateVariantResult,
} from "./types";

/** Prefix for the idempotency mark on pending regen variant rows. */
const REGEN_IDEMPOTENCY_PREFIX = "regen:variant:";

/**
 * Idempotency key for a regen variant row: distinct per parent and style, so
 * a same-style repeat replays the pending variant while a style change forks
 * a fresh one. Exported because the regenerate route reuses the key as the
 * generation attempt's idempotencyKey when it drives the variant's LLM call.
 * @param parentId
 * @param style
 * @returns {string}
 */
export function regenIdempotencyKey(
  parentId: string | null,
  style: string | null | undefined,
): string {
  return `${REGEN_IDEMPOTENCY_PREFIX}${parentId}:${style ?? "plain"}`;
}

/**
 * Regenerate a message as a NEW SIBLING VARIANT rather than mutating it.
 *
 * Creates a fresh `messages` row sharing the same `parent_id` as the target,
 * with `swipe_index = max(sibling swipe_index) + 1`, so the old variant is
 * preserved as an alternative and the new row is picked up by listMessages /
 * getMessageVariants (its variant counter increments).
 *
 * The new row copies the original's role/content as a placeholder with status
 * "sending" until a generation pass attaches final content. Idempotent: a
 * repeat while a regen variant is still pending for the same parent returns
 * the existing row instead of creating a duplicate.
 * @param database
 * @param params
 * @returns RegenerateVariantResult — ok+ids on success, ServiceError otherwise
 */
export async function regenerateMessageVariant(
  database: Kysely<DB>,
  params: RegenerateVariantParams,
): Promise<RegenerateVariantResult> {
  const { chatId, messageId, userId, userRole, style, } = params;

  // The target message must exist and belong to the chat.
  const message = await database
    .selectFrom("messages",)
    .selectAll()
    .where("id", "=", messageId,)
    .where("chat_id", "=", chatId,)
    .executeTakeFirst();

  if (!message) {
    return { code: "not_found", message: "Message not found", };
  }

  // Permission: any chat owner (owners set), admin/solo, or the message author.
  const isOwner = userId !== null && await isChatOwner(database, chatId, userId,);
  const isAdmin = can(userRole, "admin.chat",);
  const isAuthor = message.actor_id === userId;
  if (!isOwner && !isAdmin && !isAuthor) {
    return { code: "forbidden", message: "Not authorized to regenerate this message", };
  }

  // Fork position: the parent the target branches from.
  const parentId = message.parent_id ?? null;
  // Style is part of the idempotency key so a pending variant carries the
  // requested style hint forward to whichever downstream pass fills its
  // content. Style null and each named style get distinct keys, so a
  // follow-up request with a different style is NOT replayed — it gets a
  // fresh sibling variant.
  const regenKey = regenIdempotencyKey(parentId, style,);

  const variantMessageId = crypto.randomUUID();
  const baseRow = {
    id: variantMessageId,
    chat_id: chatId,
    actor_id: message.actor_id,
    parent_id: parentId,
    role: message.role,
    content: message.content,
    key_id: message.key_id,
    // Carry the source mirror verbatim: FTS5 indexes this column, and the
    // source ciphertext cannot be re-derived from `content` alone.
    content_plaintext: message.content_plaintext,
    content_type: message.content_type,
    content_format: message.content_format,
    content_encoding: message.content_encoding,
    emotion: message.emotion,
    outfit_id: message.outfit_id,
    status: MessageStatus.Sending,
    visibility: MessageVisibility.Visible,
    idempotency_key: regenKey,
  };

  // Max+1 swipe allocation races a concurrent regen (different style, so
  // the idempotency replay below misses it): both read the same max and
  // the loser hits idx_messages_swipe_unique. Allocate inside a
  // transaction and retry on that conflict only, mirroring branch-fork.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const created = await database.transaction().execute(async (tx,) => {
        // Idempotency: a pending regen variant for this parent + style is reused.
        const pending = parentId
          ? await tx
            .selectFrom("messages",)
            .select(["id", "swipe_index",],)
            .where("chat_id", "=", chatId,)
            .where("parent_id", "=", parentId,)
            .where("idempotency_key", "=", regenKey,)
            .where("status", "=", MessageStatus.Sending,)
            .executeTakeFirst()
          : undefined;

        if (pending) { return { replayedId: pending.id, swipeIndex: pending.swipe_index ?? 0, }; }

        let swipeIndex = 0;
        if (parentId) {
          const maxRow = await tx
            .selectFrom("messages",)
            .select(database.fn.max("swipe_index",).as("max_idx",),)
            .where("chat_id", "=", chatId,)
            .where("parent_id", "=", parentId,)
            .executeTakeFirst();

          swipeIndex = (maxRow?.max_idx ?? -1) + 1;
        }

        const variantRow = { ...baseRow, swipe_index: swipeIndex, };
        assertValidWrite("messages", variantRow,);
        await tx.insertInto("messages",).values(variantRow,).execute();
        return { replayedId: null, swipeIndex, };
      },);

      if (created.replayedId) {
        return {
          ok: true,
          replayed: true,
          variantMessageId: created.replayedId,
          swipeIndex: created.swipeIndex,
          style: style ?? null,
          parentId,
          actorId: message.actor_id,
        };
      }

      // FEAT-048: notify plugin event handlers that a sibling variant was created.
      await emitPluginEvent(
        registry.getAllEventHandlers(),
        "message.variant.created",
        {
          chatId,
          parentId,
          variantMessageId,
          swipeIndex: created.swipeIndex,
          actorId: message.actor_id,
          style: style ?? null,
        },
      );

      return {
        ok: true,
        replayed: false,
        variantMessageId,
        swipeIndex: created.swipeIndex,
        style: style ?? null,
        parentId,
        actorId: message.actor_id,
      };
    } catch (error) {
      if (!(error instanceof Error && error.message.includes("UNIQUE constraint failed",))) { throw error; }
    }
  }

  return { code: "conflict", message: "Could not allocate a swipe index; retry", };
}

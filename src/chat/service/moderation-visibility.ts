// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared moderation-visibility rules for chat lists.
 *
 * A live `ban` / `block` row hides chats from its target: a `global` row
 * hides every chat (whatever `scope_id` carries), a `chat` row hides only the
 * chat whose id equals its `scope_id`. Revoked (`deleted_at`) and expired rows
 * hide nothing.
 */
import { type Expression, type ExpressionBuilder, type SqlBool, } from "kysely";
import type { DB, } from "../../db/schema";

/** Moderation action types that hide chats from their target. */
export const MODERATION_BLOCK_ACTIONS = ["ban", "block",] as const;

/** A moderation row reduced to what chat visibility needs. */
export interface ModerationScopeRow {
  scope: string;
  scope_id: string | null;
}

/**
 * The chats hidden from a user by their live ban/block rows.
 * @param rows live (not revoked, not expired) `ban` / `block` rows
 * @returns `globallyBlocked` plus the ids of the chat-scoped blocks
 */
export function hiddenChatsByModeration(
  rows: ModerationScopeRow[],
): { globallyBlocked: boolean; blockedChatIds: Set<string> } {
  const globallyBlocked = rows.some((row,) => row.scope === "global");
  const blockedChatIds = new Set(
    rows
      .filter((row,) => row.scope === "chat")
      .map((row,) => row.scope_id)
      .filter((id,): id is string => id !== null),
  );

  return { globallyBlocked, blockedChatIds, };
}

/**
 * Chats without a live ban/block against the viewer: a global row, or a
 * chat-scoped row bound to the chat, that is neither revoked nor expired.
 * @param userId `target_user_id` to match
 * @returns a `where()` callback for a `chats` query
 */
export function chatsWithoutModerationBlock(
  userId: string,
): (eb: ExpressionBuilder<DB, "chats">,) => Expression<SqlBool> {
  return (eb,) =>
    eb.not(
      eb.exists(
        eb.selectFrom("moderation_actions",)
          .select("moderation_actions.id",)
          .where("moderation_actions.target_user_id", "=", userId,)
          .where("moderation_actions.deleted_at", "is", null,)
          .where("moderation_actions.action_type", "in", [...MODERATION_BLOCK_ACTIONS,],)
          .where((mb,) =>
            mb.or([
              mb("moderation_actions.scope", "=", "global",),
              mb.and([
                mb("moderation_actions.scope", "=", "chat",),
                mb("moderation_actions.scope_id", "=", eb.ref("chats.id",),),
              ],),
            ],)
          )
          .where((mb,) =>
            mb.or([
              mb("moderation_actions.expires_at", "is", null,),
              mb("moderation_actions.expires_at", ">", new Date().toISOString(),),
            ],)
          ),
      ),
    );
}

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Canonical impersonation exclusion scope.
 *
 * A user impersonating a character drives that character's turns, so the
 * character is excluded from AI turn selection. The scope mirrors
 * `updateImpersonation()` (chat/service/participants.ts): chats sharing the
 * same world AND current_location_id (when the chat has one) AND timeline_id.
 * Detached (no location) chats fall back to world+timeline; world-less chats
 * scope to the chat itself.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";

/** Chat fields that define the impersonation scope. */
export interface ImpersonationScopeChat {
  world_id: string | null;
  current_location_id: string | null;
  timeline_id: string;
}

/**
 * Actor IDs currently impersonated in a chat's canonical scope.
 * @param db
 * @param chatId
 * @param scope - Preloaded chat scope; omit to load it.
 * @returns Impersonated actor IDs in scope.
 */
export async function fetchImpersonatedActorIds(
  db: Kysely<DB>,
  chatId: string,
  scope?: ImpersonationScopeChat,
): Promise<Set<string>> {
  const chat = scope ?? await db
    .selectFrom("chats",)
    .select(["world_id", "current_location_id", "timeline_id",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  let impersonatedQuery = db
    .selectFrom("chat_participants",)
    .innerJoin("chats", "chats.id", "chat_participants.chat_id",)
    .select("chat_participants.impersonate_actor_id",)
    .where("chat_participants.impersonate_actor_id", "is not", null,);

  if (chat?.world_id) {
    impersonatedQuery = impersonatedQuery.where("chats.world_id", "=", chat.world_id,);
    if (chat.current_location_id) {
      impersonatedQuery = impersonatedQuery
        .where("chats.current_location_id", "=", chat.current_location_id,);
    }

    // Timeline scope is unconditional (NOT NULL DEFAULT 'prime'), exactly
    // as in updateImpersonation(): without it, impersonating a character
    // in one timeline suppresses their AI turns in every other timeline
    // of the same world+location.
    impersonatedQuery = impersonatedQuery
      .where("chats.timeline_id", "=", chat.timeline_id,);
  } else {
    impersonatedQuery = impersonatedQuery.where("chat_participants.chat_id", "=", chatId,);
  }

  const rows = await impersonatedQuery.execute();

  return new Set(
    rows.map((r,) => r.impersonate_actor_id).filter((id,): id is string => id !== null),
  );
}

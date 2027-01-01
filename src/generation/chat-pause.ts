// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-chat pause hold shared by every generation surface.
 *
 * The pause toggle only writes `chats.story_state`; new-work entry points
 * (continue, retry, regenerate, job retry/defer) must refuse with the same
 * 409 contract as the primary generate route. Callers must run chat
 * authorization first so non-members keep the 403 (no pause oracle).
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { jsonError, } from "../routes/http-utils";
import { storyStateIsPaused, } from "./auto-gen/cascade-pause-watcher";

/** Exact 409 message shared with the primary generate validator. */
export const CHAT_PAUSED_MESSAGE = "Chat is paused - resume to generate";

/**
 * Read a chat's per-chat pause hold.
 * @param database - Active Kysely database
 * @param chatId - Chat to check
 * @returns True only when the chat row exists and `story_state.isPaused === true`
 */
export async function isChatPaused(database: Kysely<DB>, chatId: string,): Promise<boolean> {
  const row = await database
    .selectFrom("chats",)
    .select("story_state",)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  return storyStateIsPaused(row?.story_state,);
}

/**
 * @returns the 409 response for a paused chat
 */
export function chatPausedResponse(): Response {
  return jsonError({ message: CHAT_PAUSED_MESSAGE, status: 409, },);
}

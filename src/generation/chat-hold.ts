// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-chat generation hold (`chats.story_state.isPaused`).
 *
 * Shared gate for primary generation and the control-plane entry points
 * (retry, continue, regenerate, job defer/retry) so every new start refuses
 * the same paused chat with the same 409 body. In-flight work is untouched.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { jsonError, } from "../routes/http-utils";
import { storyStateIsPaused, } from "./auto-gen/cascade-pause-watcher";

/**
 * Whether the chat story state is paused.
 * @param db
 * @param chatId
 * @returns true when `story_state.isPaused` is exactly true
 */
export async function isChatPaused(db: Kysely<DB>, chatId: string,): Promise<boolean> {
  const row = await db
    .selectFrom("chats",)
    .select("story_state",)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  return storyStateIsPaused(row?.story_state,);
}

/**
 * 409 response when the chat is paused, null otherwise.
 * @param db
 * @param chatId
 * @returns the paused-chat Response, or null when generation may proceed
 */
export async function chatPausedResponse(db: Kysely<DB>, chatId: string,): Promise<Response | null> {
  if (!(await isChatPaused(db, chatId,))) { return null; }
  return jsonError({ message: "Chat is paused - resume to generate", status: 409, },);
}

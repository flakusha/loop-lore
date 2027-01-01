// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Dispatch history resolution shared by the slash-command dispatch and the GM
 * natural-language tool-execution path: the active-branch root-to-tip walk and
 * the `{{summary}}` checkpoint validation over it.
 */

import type { Kysely, } from "kysely";
import { loadBranch, walkMessagePath, } from "../../chat/service/branch-helpers";
import type { DB, } from "../../db/schema";
import { findValidCheckpoint, } from "../../generation/summary-checkpoint";

/**
 * Resolve the active-branch root-to-tip walk for one dispatch: the branch
 * tip when the chat has an active branch, otherwise the newest row's parent
 * chain. Shared by the `{{summary}}` checkpoint validation and the dispatch
 * message window so both see the SAME sequence per dispatch.
 *
 * Legacy chats whose rows carry no `parent_id` links are flagged
 * `legacyUnbranched`: `walkMessagePath` would return only the tip itself, so
 * callers keep the historical newest-50 whole-chat window there. A dangling
 * `active_branch_id` (no branch row) falls back the same way.
 * @param database - Kysely instance
 * @param chatId - Target chat
 * @param branchId - The chat's active branch, when set
 * @returns the walk ids (root-to-tip, possibly just the unlinked tip) and
 * whether the caller should use the legacy whole-chat window
 */
export async function resolveDispatchWalk(
  database: Kysely<DB>,
  chatId: string,
  branchId: string | null | undefined,
): Promise<{ pathIds: string[]; legacyUnbranched: boolean }> {
  if (branchId) {
    const branch = await loadBranch(database, chatId, branchId,);
    if (!branch) { return { pathIds: [], legacyUnbranched: true, }; }
    return {
      pathIds: await walkMessagePath(database, chatId, branch.parent_message_id,),
      legacyUnbranched: false,
    };
  }

  const newest = await database
    .selectFrom("messages",)
    .select(["id", "parent_id",],)
    .where("chat_id", "=", chatId,)
    .orderBy("created_at", "desc",)
    .executeTakeFirst();

  if (!newest) { return { pathIds: [], legacyUnbranched: true, }; }
  // Unlinked tip: no walkable chain, keep the legacy window.
  if (newest.parent_id === null) {
    return { pathIds: [newest.id,], legacyUnbranched: true, };
  }

  return {
    pathIds: await walkMessagePath(database, chatId, newest.id,),
    legacyUnbranched: false,
  };
}

/**
 * Resolve the `{{summary}}` checkpoint for one dispatch by validating against
 * the SAME root-to-tip branch walk the stamper hashed (the assembled prompt),
 * never a bounded window: a checkpoint whose anchor sits older than the
 * fetched 50-row window is still honored (branch-prefix hashes only match
 * over the full walk).
 *
 * Cost: shares the per-dispatch walk already computed by
 * {@link resolveDispatchWalk} (bounded at maxDepth 1000), so this adds only
 * one set-based `WHERE id IN` fetch over the walk ids — no LIKE probe and no
 * second walk; a cached walk is the obvious follow-up if it ever shows on a
 * profile.
 * @param database - Kysely instance
 * @param pathIds - The active branch's root-to-tip walk ids
 * @param branchId - The chat's active branch, when set
 * @returns the newest valid checkpoint summary, or undefined
 */
export async function dispatchCheckpointSummary(
  database: Kysely<DB>,
  pathIds: string[],
  branchId: string | null | undefined,
): Promise<string | undefined> {
  if (pathIds.length === 0) { return undefined; }

  const rows = await database
    .selectFrom("messages",)
    .select(["id", "content", "metadata",],)
    .where("id", "in", pathIds,)
    .execute();

  const byId = new Map(rows.map((row,) => [row.id, row,]),);
  const walk = pathIds
    .map((id,) => byId.get(id,))
    .filter((row,) => row !== undefined);

  return findValidCheckpoint(walk, branchId ?? undefined,)?.summary;
}

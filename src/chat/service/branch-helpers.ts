// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 272

/**
 * Chat-branch helpers facade — shared branch-row surface for the service.
 * The recursive message-path walk and the branch-row DB helpers live in
 * `branch-helpers-db.ts`; existing importers keep this module path.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";

/**
 * Next auto-name: "Branch N" where N is the existing count + 1, advanced by
 * `attempt` so a retry cannot land on the same taken label.
 *
 * The count read is unlocked, so two concurrent forks CAN compute the same
 * name; the `(chat_id, name)` UNIQUE index (migration 032) is the real
 * arbiter. Callers must retry the insert on a name conflict rather than trust
 * this value.
 * @param db
 * @param chatId
 * @param attempt
 * @returns {Promise<string>}
 */
export async function nextAutoName(
  db: Kysely<DB>,
  chatId: string,
  attempt = 0,
): Promise<string> {
  const row = await db
    .selectFrom("chat_branches",)
    .select((eb,) => eb.fn.count<number>("id",).as("n",))
    .where("chat_id", "=", chatId,)
    .executeTakeFirst();

  return `Branch ${Number(row?.n ?? 0,) + 1 + attempt}`;
}

/**
 * The chat's displayed branch pointer, or null when it was never populated
 * (chats that forked before the column existed).
 * @param db
 * @param chatId
 * @returns {Promise<string | null>}
 */
export async function activeBranchId(db: Kysely<DB>, chatId: string,): Promise<string | null> {
  const chat = await db
    .selectFrom("chats",)
    .select(["active_branch_id",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  return chat?.active_branch_id ?? null;
}

/**
 * Point the chat's displayed branch at `branchId`. Runs through the caller's
 * executor so it can join an existing transaction; fork and switch both keep
 * `chats.active_branch_id` in lockstep with the per-row `is_active` flags.
 * @param db
 * @param chatId
 * @param branchId
 * @returns {Promise<void>}
 */
export async function setActiveBranchId(
  db: Kysely<DB>,
  chatId: string,
  branchId: string,
): Promise<void> {
  await db
    .updateTable("chats",)
    .set({ active_branch_id: branchId, },)
    .where("id", "=", chatId,)
    .execute();
}

export {
  BRANCH_NOT_FOUND,
  type BranchRow,
  getMessagesForBranch,
  listBranches,
  loadBranch,
  messagePathChain,
  walkMessagePath,
  withBranch,
  withMeta,
  withMetaBatch,
} from "./branch-helpers-db";

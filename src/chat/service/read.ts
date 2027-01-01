// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Message read operations: access check, listing, variants.
 */
import { type Kysely, sql, } from "kysely";
import { ChatVisibility, MessageVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { can, } from "../../users/permissions";
import { isSpoilerScopeActive, resolveSpoilerScope, UNRESTRICTED_SPOILER_SCOPE, } from "../spoiler-free";
import { getModerationBlock, } from "./access";
import { messagePathChain, } from "./branch-helpers";
import { isChatOwner, } from "./owners-core";
import type {
  ListMessagesParams,
  ServiceError,
} from "./types";

/**
 * Ban/block denial for a participant, or null when reading is allowed.
 * Shared by the author shortcut and the public-chat branch so neither can
 * bypass moderation.
 * @param database
 * @param chatId
 * @param userId
 * @returns The denial, or null.
 */
async function moderationDenial(
  database: Kysely<DB>,
  chatId: string,
  userId: string,
): Promise<ServiceError | null> {
  const participant = await database
    .selectFrom("chat_participants",)
    .select("actor_id",)
    .where("chat_id", "=", chatId,)
    .where("actor_id", "=", userId,)
    .executeTakeFirst();

  if (!participant) { return null; }

  const block = await getModerationBlock(database, chatId, userId,);
  if (block === "ban") { return { code: "forbidden", message: "User is banned", }; }
  if (block === "block") { return { code: "forbidden", message: "User is blocked", }; }
  return null;
}

/**
 * Check if a user can access a specific message.
 * @param database
 * @param messageId
 * @param userId
 * @param userRole
 * @returns The message row if access granted, or ServiceError
 */
export async function getMessageWithAccess(
  database: Kysely<DB>,
  messageId: string,
  userId: string | null,
  userRole: string | null,
): Promise<Record<string, unknown> | ServiceError> {
  const message = await database
    .selectFrom("messages",)
    .selectAll()
    .where("id", "=", messageId,)
    .executeTakeFirst();

  if (!message) {
    return { code: "not_found", message: "Message not found", };
  }

  const chat = await database
    .selectFrom("chats",)
    .select(["created_by", "visibility",],)
    .where("id", "=", message.chat_id,)
    .executeTakeFirst();

  if (!chat) {
    return { code: "not_found", message: "Message not found", };
  }

  if (can(userRole, "admin.chat",) || (userId !== null && await isChatOwner(database, message.chat_id, userId,))) {
    return message;
  }

  if (userId !== null) {
    // A ban/block applies to the author too: being the sender is not a
    // moderation bypass. The author shortcut then only covers visible rows.
    const denial = await moderationDenial(database, message.chat_id, userId,);
    if (denial) { return denial; }
    // Hidden rows are not readable by their author either (CH-10): the author
    // shortcut covers visible rows only; privileged branches above (admin,
    // chat owner) keep moderation access.
    if (message.actor_id === userId && message.visibility === MessageVisibility.Visible) {
      return message;
    }
  }

  // Public-chat branch mirrors checkChatAccess: guests (null userId, guest
  // role via `chat.join`) and authed strangers may read single messages —
  // but only VISIBLE ones. Moderator-hidden rows are private to the
  // privileged branches above (BUG-moderator-hidden-message).
  if (
    chat.visibility === ChatVisibility.Public &&
    (userId !== null || can(userRole, "chat.join",)) &&
    message.visibility === MessageVisibility.Visible
  ) {
    // Banned/blocked participants must not get public-branch access.
    if (userId !== null) {
      const denial = await moderationDenial(database, message.chat_id, userId,);
      if (denial) { return denial; }
    }

    return message;
  }

  return { code: "not_found", message: "Message not found", };
}

/**
 * Page-depth bound for the OFFSET listing paths. The HTTP contract is
 * `?page=&pageSize=` (jsonPaginated total), so keyset cursors cannot replace
 * OFFSET without breaking clients; deep pages past this offset return the
 * (counted) empty page instead of scanning/discarding unbounded rows.
 * ponytail: 100k rows of index walk is the accepted ceiling — revisit only
 * if a chat legitimately grows past it and the contract gains a cursor.
 */
export const MAX_MESSAGE_LIST_OFFSET = 100_000;

/**
 * List messages in a chat with pagination and variant info.
 * @param database
 * @param params
 * @returns void
 */
export async function listMessages(
  database: Kysely<DB>,
  params: ListMessagesParams,
): Promise<{ data: Record<string, unknown>[]; total: number }> {
  const page = Number.isFinite(params.page,) ? Math.max(1, Math.floor(params.page ?? 1,),) : 1;
  const pageSize = Number.isFinite(params.pageSize,)
    ? Math.min(Math.max(1, Math.floor(params.pageSize ?? 20,),), 200,)
    : 20;

  const offset = (page - 1) * pageSize;

  // BUG-324a2c9: with a conversation branch active (and no pinned parentId),
  // the default list is the ACTIVE BRANCH's root-to-tip path — not every row
  // in the chat — so switching branches actually swaps the displayed chain.
  if (params.parentId === undefined) {
    const branchList = await listActiveBranchPage(database, params.chatId, page, pageSize,);
    if (branchList) { return branchList; }
  }

  // Explicit spoiler-free scope (XG-36): the parent-filtered listing is
  // restricted to the active branch chain; default off stays untouched.
  const spoilerScope = params.spoilerFree === true
    ? await resolveSpoilerScope(database, params.chatId, { spoilerFree: true, },)
    : UNRESTRICTED_SPOILER_SCOPE;

  const allowedMessageIds = isSpoilerScopeActive(spoilerScope,) ? spoilerScope.allowedMessageIds : null;
  if (allowedMessageIds !== null && allowedMessageIds.size === 0) {
    return { data: [], total: 0, };
  }

  let countQuery = database
    .selectFrom("messages",)
    .select(database.fn.countAll<number>().as("total",),)
    .where("chat_id", "=", params.chatId,)
    .where("visibility", "=", "visible",);

  if (params.parentId !== undefined) {
    countQuery = countQuery.where("parent_id", "=", params.parentId,);
  }

  if (allowedMessageIds !== null) {
    countQuery = countQuery.where("id", "in", [...allowedMessageIds,],);
  }

  const countResult = await countQuery.executeTakeFirst();
  const total = countResult?.total ?? 0;

  let listQuery = database
    .selectFrom("messages",)
    .selectAll()
    .where("chat_id", "=", params.chatId,)
    .where("visibility", "=", "visible",);

  if (params.parentId !== undefined) {
    listQuery = listQuery.where("parent_id", "=", params.parentId,);
  }

  if (allowedMessageIds !== null) {
    listQuery = listQuery.where("id", "in", [...allowedMessageIds,],);
  }

  if (offset > MAX_MESSAGE_LIST_OFFSET) {
    return { data: [], total, };
  }

  const messages = await listQuery
    .orderBy("created_at", "asc",)
    .limit(pageSize,)
    .offset(offset,)
    .execute();

  const enriched = await withVariantInfo(database, params.chatId, messages,);

  return { data: enriched as unknown as Record<string, unknown>[], total, };
}

/**
 * Bug 324a2c9: page the ACTIVE branch's root-to-tip message path instead of
 * every row in the chat. Returns null when the chat has no resolvable active
 * branch, so unbranched chats keep the flat created_at listing.
 * @param database
 * @param chatId
 * @param page
 * @param pageSize
 */
async function listActiveBranchPage(
  database: Kysely<DB>,
  chatId: string,
  page: number,
  pageSize: number,
): Promise<{ data: Record<string, unknown>[]; total: number } | null> {
  const chat = await database
    .selectFrom("chats",)
    .select(["active_branch_id",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  if (!chat?.active_branch_id) { return null; }

  const branch = await database
    .selectFrom("chat_branches",)
    .select(["parent_message_id",],)
    .where("id", "=", chat.active_branch_id,)
    .where("chat_id", "=", chatId,)
    .executeTakeFirst();

  if (!branch) { return null; }

  const offset = (page - 1) * pageSize;
  // One recursive walk serves page + total: COUNT(*) OVER () rides the page
  // slice (window evaluates before LIMIT), so the chain is walked once per
  // request instead of twice. Depth is unique along a single-parent chain,
  // so ORDER BY depth DESC is a total root-to-tip order. The count-only
  // fallback runs solely for empty/overflow/deep pages, where the window
  // yields no row to carry the total (and no page rows are fetched at all).
  const chain = messagePathChain(chatId, branch.parent_message_id, 1000,);

  const countVisible = async (): Promise<number> => {
    const countResult = await sql<{ total: number }>`
      ${chain}
      SELECT COUNT(*) AS total
        FROM chain c JOIN messages m ON m.id = c.id
       WHERE m.chat_id = ${chatId} AND m.visibility = 'visible'
    `.execute(database,);

    return Number(countResult.rows[0]?.total ?? 0,);
  };

  if (offset > MAX_MESSAGE_LIST_OFFSET) {
    return { data: [], total: await countVisible(), };
  }

  const pageRows = await sql<DB["messages"] & { total: number }>`
    ${chain}
    SELECT m.*, COUNT(*) OVER () AS total
      FROM chain c JOIN messages m ON m.id = c.id
     WHERE m.chat_id = ${chatId} AND m.visibility = 'visible'
     ORDER BY c.depth DESC
     LIMIT ${pageSize} OFFSET ${offset}
  `.execute(database,);

  const rows = pageRows.rows.map((row,) => {
    const copy: Record<string, unknown> = { ...row, };
    const total = Number(copy.total ?? 0,);
    delete copy.total;
    return { row: copy, total, };
  },);

  const total = rows[0]?.total ?? await countVisible();
  const enriched = await withVariantInfo(database, chatId, rows.map((r,) => r.row),);
  return { data: enriched as unknown as Record<string, unknown>[], total, };
}

/**
 * Attach swipe variant counts/indexes to the page rows.
 * @param database
 * @param chatId
 * @param messages
 */
async function withVariantInfo(
  database: Kysely<DB>,
  chatId: string,
  messages: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  // Compute variant counts and the persisted selected index per parent.
  const parentIdSet = new Set<string>();
  for (const m of messages) { if (m.parent_id) { parentIdSet.add(m.parent_id as string,); } }
  const parentIds = [...parentIdSet,];
  const variantCounts = new Map<string, number>();
  const selectedByParent = new Map<string, number>();

  if (parentIds.length > 0) {
    // One GROUP BY over the page parents (parent-leading 065 index) instead
    // of materialising every sibling row per parent just to count them:
    // same counts, O(parents) rows returned however many swipes a parent has.
    const siblingCounts = await database
      .selectFrom("messages",)
      .select(["parent_id", sql<number>`count(*)`.as("n",),],)
      .where("parent_id", "in", parentIds,)
      .where("chat_id", "=", chatId,)
      .where("visibility", "=", "visible",)
      .groupBy("parent_id",)
      .execute();

    for (const s of siblingCounts) {
      variantCounts.set(s.parent_id!, Number(s.n,),);
    }

    // Persisted selection (PATCH /messages/:id/variant, migration 061) lives
    // on the parent row. NULL means legacy index 0. Clamp against the visible
    // sibling set in this chat — the same set/order the GET variant selector
    // addresses — so a hidden/deleted/out-of-range selection never leaks a
    // sibling from another chat or a hidden row.
    const parents = await database
      .selectFrom("messages",)
      .select(["id", "selected_swipe_index",],)
      .where("id", "in", parentIds,)
      .where("chat_id", "=", chatId,)
      .execute();

    for (const p of parents) {
      const count = variantCounts.get(p.id,) ?? 0;
      const raw = p.selected_swipe_index;
      const idx = raw === null || !Number.isFinite(raw,) ? 0 : Math.max(0, Math.floor(raw,),);
      selectedByParent.set(p.id, count > 0 ? Math.min(idx, count - 1,) : 0,);
    }
  }

  return Array.from(messages, (m,) => ({
    ...m,
    variantIndex: m.parent_id ? (selectedByParent.get(m.parent_id as string,) ?? 0) : undefined,
    totalVariants: m.parent_id ? (variantCounts.get(m.parent_id as string,) ?? 1) : undefined,
  }),);
}

/**
 * Get message variants (swipe alternatives).
 * @param database
 * @param parentId
 * @param chatId
 * @returns void
 */
export async function getMessageVariants(
  database: Kysely<DB>,
  parentId: string,
  chatId: string,
): Promise<Record<string, unknown>[]> {
  return database
    .selectFrom("messages",)
    .selectAll()
    .where("parent_id", "=", parentId,)
    .where("chat_id", "=", chatId,)
    .orderBy("swipe_index", "asc",)
    .orderBy("created_at", "asc",)
    .execute();
}

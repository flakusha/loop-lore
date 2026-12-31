// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Spoiler-free read semantics over conversation branches (XG-36).
 *
 * One shared scope rule: when explicitly opted in (`spoilerFree: true`) and
 * the chat has a resolvable active branch, reads are restricted to that
 * branch's root-to-fork message chain. With the flag off (default) or no
 * active branch, every filter is a byte-identical pass-through.
 *
 * Pure filters never mutate their inputs and are idempotent; resolving the
 * scope and filtering rows performs no writes.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { walkMessagePath, } from "./service/branch-helpers-db";

/** Hard bound on the branch chain walk, matching the existing branch reads. */
export const SPOILER_SCOPE_MAX_DEPTH = 1000;

/**
 * Resolved spoiler scope. `active` is true only when the caller opted in AND
 * an active branch chain was resolved; otherwise filters preserve input rows.
 */
export interface SpoilerScope {
  active: boolean;
  chatId: string | null;
  branchId: string | null;
  allowedMessageIds: ReadonlySet<string> | null;
}

/** Default-off scope: every spoiler filter passes rows through unchanged. */
export const UNRESTRICTED_SPOILER_SCOPE: SpoilerScope = Object.freeze({
  active: false,
  chatId: null,
  branchId: null,
  allowedMessageIds: null,
},);

/**
 * Whether a scope actually restricts reads.
 * @param scope - candidate scope
 * @returns true when a branch chain must filter rows
 */
export function isSpoilerScopeActive(
  scope: SpoilerScope | null | undefined,
): scope is SpoilerScope & { active: true; branchId: string; allowedMessageIds: ReadonlySet<string> } {
  return scope?.active === true && scope.branchId !== null && scope.allowedMessageIds !== null;
}

/** Minimal message row shape the scope checks (id only). */
export interface SpoilerMessageRow {
  id?: string | null;
}

/** Minimal memory evidence shape the spoiler rule checks. */
export interface SpoilerMemoryRow {
  branchId?: string | null;
  sourceMessageId?: string | null;
  sourceMessageIds?: readonly string[] | null;
  sourceChatId?: string | null;
  sourceChatIds?: readonly string[] | null;
}

/** Minimal game-state snapshot shape the spoiler rule checks. */
export interface SpoilerGameStateRow {
  branchId?: string | null;
  messageId?: string | null;
}

/**
 * Resolve the active-branch spoiler scope for a chat.
 *
 * Returns {@link UNRESTRICTED_SPOILER_SCOPE} when the flag is off, when the
 * chat has no `active_branch_id`, or when that branch row is missing (the
 * flat/legacy read behavior is preserved). Never writes.
 * @param db - database handle
 * @param chatId - chat to scope
 * @param opts - explicit opt-in flag and optional walk depth bound
 * @returns the resolved scope
 */
export async function resolveSpoilerScope(
  db: Kysely<DB>,
  chatId: string,
  opts?: { spoilerFree?: boolean; maxDepth?: number },
): Promise<SpoilerScope> {
  if (opts?.spoilerFree !== true) { return UNRESTRICTED_SPOILER_SCOPE; }

  const chat = await db
    .selectFrom("chats",)
    .select(["active_branch_id",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  const branchId = chat?.active_branch_id ?? null;
  if (!branchId) { return UNRESTRICTED_SPOILER_SCOPE; }

  const branch = await db
    .selectFrom("chat_branches",)
    .select(["parent_message_id",],)
    .where("id", "=", branchId,)
    .where("chat_id", "=", chatId,)
    .executeTakeFirst();

  if (!branch) { return UNRESTRICTED_SPOILER_SCOPE; }

  const chain = await walkMessagePath(
    db,
    chatId,
    branch.parent_message_id,
    opts?.maxDepth ?? SPOILER_SCOPE_MAX_DEPTH,
  );

  return { active: true, chatId, branchId, allowedMessageIds: new Set(chain,), };
}

/**
 * Keep only messages on the allowed branch chain.
 * @param rows - candidate message rows
 * @param scope - resolved spoiler scope
 * @returns unchanged array when off; filtered copy when active
 */
export function filterMessagesBySpoilerScope<T extends SpoilerMessageRow,>(
  rows: T[],
  scope: SpoilerScope | null | undefined,
): T[] {
  if (!isSpoilerScopeActive(scope,)) { return rows; }
  const allowed = scope.allowedMessageIds;
  return rows.filter((row,) => typeof row.id === "string" && allowed.has(row.id,));
}

/**
 * Rejection reason for one memory under the spoiler rule.
 *
 * Branch-bound memories from another branch and memories whose source
 * message evidence lies outside the allowed chain are hidden. Branch-agnostic
 * memories with no source-message evidence stay visible.
 * @param memory - candidate memory row
 * @param scope - resolved spoiler scope
 * @returns `spoiler:*` reason, or null when the memory is allowed
 */
export function spoilerMemoryRejection(
  memory: SpoilerMemoryRow,
  scope: SpoilerScope | null | undefined,
): string | null {
  if (!isSpoilerScopeActive(scope,)) { return null; }
  if (memory.branchId != null && memory.branchId !== scope.branchId) {
    return "spoiler:branch_mismatch";
  }

  const sourceIds = memory.sourceMessageIds && memory.sourceMessageIds.length > 0
    ? memory.sourceMessageIds
    : memory.sourceMessageId
    ? [memory.sourceMessageId,]
    : [];

  // Cross-chat carry-forward memories keep original message IDs from another
  // chat; only apply the branch-chain check when every source chat is this chat.
  const sourceChats = memory.sourceChatIds && memory.sourceChatIds.length > 0
    ? memory.sourceChatIds
    : memory.sourceChatId
    ? [memory.sourceChatId,]
    : [];

  const sourceScopeApplies = sourceChats.length === 0 ||
    (scope.chatId !== null && sourceChats.every((id,) => id === scope.chatId));

  if (sourceScopeApplies && sourceIds.some((id,) => !scope.allowedMessageIds.has(id,))) {
    return "spoiler:source_outside_branch";
  }

  return null;
}

/**
 * Keep only memories allowed by the spoiler rule.
 * @param memories - candidate memories
 * @param scope - resolved spoiler scope
 * @returns unchanged array when off; filtered copy when active
 */
export function filterMemoriesBySpoilerScope<T extends SpoilerMemoryRow,>(
  memories: T[],
  scope: SpoilerScope | null | undefined,
): T[] {
  if (!isSpoilerScopeActive(scope,)) { return memories; }
  return memories.filter((memory,) => spoilerMemoryRejection(memory, scope,) === null);
}

/**
 * Rejection reason for one game-state snapshot under the spoiler rule.
 * @param row - candidate snapshot row
 * @param scope - resolved spoiler scope
 * @returns `spoiler:*` reason, or null when the snapshot is allowed
 */
export function spoilerGameStateRejection(
  row: SpoilerGameStateRow,
  scope: SpoilerScope | null | undefined,
): string | null {
  if (!isSpoilerScopeActive(scope,)) { return null; }
  if ((row.branchId ?? null) !== scope.branchId) { return "spoiler:branch_mismatch"; }
  if (row.messageId != null && !scope.allowedMessageIds.has(row.messageId,)) {
    return "spoiler:message_outside_branch";
  }

  return null;
}

/**
 * Keep only game-state snapshots allowed by the spoiler rule.
 * @param rows - candidate snapshot rows
 * @param scope - resolved spoiler scope
 * @returns unchanged array when off; filtered copy when active
 */
export function filterGameStatesBySpoilerScope<T extends SpoilerGameStateRow,>(
  rows: T[],
  scope: SpoilerScope | null | undefined,
): T[] {
  if (!isSpoilerScopeActive(scope,)) { return rows; }
  return rows.filter((row,) => spoilerGameStateRejection(row, scope,) === null);
}

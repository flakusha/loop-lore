// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat-branch DB helpers (FEAT-045).
 *
 * Split from `branches.ts` to keep the service under the file-size gate;
 * both helpers are Kysely-only and branch-table-specific.
 */
import { type Kysely, type RawBuilder, sql, } from "kysely";
import type { DB, } from "../../db/schema";
import { checkChatAccess, } from "./access";
import type { ChatBranchWithMeta, ListBranchesResult, } from "./branches";
import { checkMergeAccess, } from "./merge/merge-service";
import type { ServiceError, } from "./types";
/** Shared 404 for a branch row that is missing or owned by another chat. */
export const BRANCH_NOT_FOUND: ServiceError = {
  code: "not_found",
  message: "Branch not found in chat",
};

/**
 * Shared `WITH RECURSIVE chain` fragment walking `messages.parent_id` from
 * `tipId` up to the root. Depth is unique along a single-parent chain, so
 * `ORDER BY depth DESC` is a total root-to-tip order. Cycles are not detected
 * and yield duplicate ids up to `maxDepth`; the nearest-tip rows survive.
 * @param chatId
 * @param tipId
 * @param maxDepth Must be >= 1.
 * @returns {RawBuilder} The recursive CTE to compose under a SELECT.
 */
export function messagePathChain(
  chatId: string,
  tipId: string,
  maxDepth: number,
): RawBuilder<unknown> {
  return sql`
    WITH RECURSIVE chain(id, parent_id, depth) AS (
      SELECT id, parent_id, 0 FROM messages WHERE id = ${tipId} AND chat_id = ${chatId}
      UNION ALL
      SELECT m.id, m.parent_id, c.depth + 1
        FROM messages m JOIN chain c ON m.id = c.parent_id
       WHERE m.chat_id = ${chatId} AND c.depth < ${maxDepth - 1}
    )`;
}

/**
 * Walk `messages.parent_id` from `tipId` up to the root, returning
 * root-to-tip message ids in ONE recursive-CTE statement. Bounded by
 * `maxDepth` to defend against pathological/cyclic trees: cycles are not
 * detected and yield duplicate ids up to `maxDepth`; truncation keeps the
 * rows nearest the tip.
 * @param db
 * @param chatId
 * @param tipId
 * @param maxDepth
 * @returns {Promise<string[]>}
 */
export async function walkMessagePath(
  db: Kysely<DB>,
  chatId: string,
  tipId: string,
  maxDepth = 1000,
): Promise<string[]> {
  if (maxDepth <= 0) { return []; }
  const rows = await sql<{ id: string }>`
    ${messagePathChain(chatId, tipId, maxDepth,)}
    SELECT id FROM chain ORDER BY depth DESC
  `.execute(db,);

  return rows.rows.map((r,) => r.id);
}

/**
 * Resolve the message chain for a branch: walk from the branch tip
 * (parent_message_id) to the root. Returns root-to-tip message ids.
 * @param {Kysely<DB>} db
 * @param {string} chatId
 * @param {string} branchId
 * @param {string} actorId
 * @returns {Promise<string[]>}
 */
export async function getMessagesForBranch(
  db: Kysely<DB>,
  chatId: string,
  branchId: string,
  actorId: string,
): Promise<string[]> {
  const access = await checkChatAccess(db, chatId, actorId, null,);
  if (!access.ok) { return []; }
  const branch = await db
    .selectFrom("chat_branches",)
    .select(["chat_id", "parent_message_id",],)
    .where("id", "=", branchId,)
    .executeTakeFirst();

  if (!branch || branch.chat_id !== chatId) { return []; }
  return walkMessagePath(db, chatId, branch.parent_message_id,);
}

/**
 * List all branches in a chat with computed metadata. Caller must have
 * chat access (owner/participant/admin). `isActive` mirrors the per-row
 * `is_active` flag; the displayed branch equals `chats.active_branch_id`.
 * @param db
 * @param chatId
 * @param actorId
 * @returns {Promise<ListBranchesResult>}
 */
export async function listBranches(
  db: Kysely<DB>,
  chatId: string,
  actorId: string,
): Promise<ListBranchesResult> {
  const access = await checkChatAccess(db, chatId, actorId, null,);
  if (!access.ok) { return access.error; }

  const rows = await db
    .selectFrom("chat_branches",)
    .selectAll()
    .where("chat_id", "=", chatId,)
    .orderBy("created_at", "asc",)
    .execute();

  const branches = await withMetaBatch(db, chatId, rows,);

  return { ok: true, branches, };
}

// ── FEAT-046: shared branch-row helpers ───────────────────────

/** Columns of `chat_branches` the navigation API reads. */
export interface BranchRow {
  id: string;
  chat_id: string;
  parent_message_id: string;
  name: string;
  created_at: string;
  is_active: number;
}

/**
 * Load a branch row, or null when it is missing or owned by another chat.
 * @param db
 * @param chatId
 * @param branchId
 * @returns {Promise<BranchRow | null>}
 */
export async function loadBranch(
  db: Kysely<DB>,
  chatId: string,
  branchId: string,
): Promise<BranchRow | null> {
  const row = await db
    .selectFrom("chat_branches",)
    .selectAll()
    .where("id", "=", branchId,)
    .executeTakeFirst();

  return row && row.chat_id === chatId ? row : null;
}

/**
 * Actor-scoped branch access: the chat guard runs FIRST, so `run` can never
 * probe or mutate a branch in a chat the actor cannot see.
 * @param db
 * @param params
 * @param params.chatId
 * @param params.branchId
 * @param params.actorId
 * @param run
 * @returns {Promise<R | ServiceError>}
 */
export async function withBranch<R extends object,>(
  db: Kysely<DB>,
  params: { chatId: string; branchId: string; actorId: string; userRole?: string | null },
  run: (row: BranchRow,) => Promise<R>,
  opts?: { requireMembership?: boolean },
): Promise<R | ServiceError> {
  const { chatId, branchId, actorId, } = params;
  const access = opts?.requireMembership
    ? await checkMergeAccess(db, chatId, actorId, params.userRole ?? null,)
    : await checkChatAccess(db, chatId, actorId, null,);

  if (!access.ok) { return access.error; }
  const row = await loadBranch(db, chatId, branchId,);
  if (!row) { return BRANCH_NOT_FOUND; }
  return run(row,);
}

/**
 * Decorate rows with walk-derived metadata (message count + last activity)
 * Decorate rows with walk-derived metadata (message count + last activity)
 * in ONE recursive-CTE statement for the batch. The CTE seeds from every
 * branch tip at once; each step carries its branch of origin, so shared
 * ancestors are counted per branch inside SQLite instead of one
 * walkMessagePath round-trip per row. Semantics mirror walkMessagePath:
 * depth bound 1000 (`c.depth < 999`), UNION ALL duplicates on cycles
 * count toward the total, a tip missing from this chat yields count 0 /
 * lastActivity null, and caller order is preserved.
 * @param db
 * @param chatId
 * @param rows
 * @returns {Promise<ChatBranchWithMeta[]>}
 */
export async function withMetaBatch(
  db: Kysely<DB>,
  chatId: string,
  rows: readonly BranchRow[],
): Promise<ChatBranchWithMeta[]> {
  if (rows.length === 0) { return []; }

  const idList = sql.join(
    rows.map((row,) => sql`${row.id}`),
    sql`, `,
  );

  const meta = await sql<{ branch_id: string; n: number; tip_created_at: string | null }>`
    WITH RECURSIVE chain(branch_id, id, parent_id, depth, tip_created_at) AS (
      SELECT b.id, m.id, m.parent_id, 0, m.created_at
        FROM chat_branches b
        JOIN messages m ON m.id = b.parent_message_id
       WHERE b.chat_id = ${chatId} AND m.chat_id = ${chatId}
         AND b.id IN (${idList})
      UNION ALL
      SELECT c.branch_id, m.id, m.parent_id, c.depth + 1, c.tip_created_at
        FROM messages m JOIN chain c ON m.id = c.parent_id
       WHERE m.chat_id = ${chatId} AND c.depth < 999
    )
    SELECT branch_id, COUNT(*) AS n, MAX(tip_created_at) AS tip_created_at
      FROM chain GROUP BY branch_id
  `.execute(db,);

  const byBranch = new Map(meta.rows.map((m,) => [m.branch_id, m,]),);

  return rows.map((row,) => {
    const m = byBranch.get(row.id,);

    return {
      id: row.id,
      chatId: row.chat_id,
      parentMessageId: row.parent_message_id,
      name: row.name,
      createdAt: row.created_at,
      isActive: Number(row.is_active,) === 1,
      messageCount: Number(m?.n ?? 0,),
      lastActivity: m?.tip_created_at ?? null,
    };
  },);
}

/** Decorate a single row with walk-derived metadata; see withMetaBatch. */
export async function withMeta(
  db: Kysely<DB>,
  chatId: string,
  row: BranchRow,
): Promise<ChatBranchWithMeta> {
  return (await withMetaBatch(db, chatId, [row,],))[0]!;
}

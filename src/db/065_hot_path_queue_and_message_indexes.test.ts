// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Query-plan pins for the 065 hot-path composite indexes (final schema).
 *
 * Each index was added because its production query was sorting or scanning;
 * these tests pin, via EXPLAIN QUERY PLAN, that the planner still picks the
 * 065 index (and drops its temp B-tree sort) for the exact statement shape
 * production builds, cited per test. A future query rewrite that silently
 * drops back to a scan or a sort fails here instead of in production latency.
 *
 * Resource contract (parallel-safe): one private `:memory:` DB per test via
 * createTestDb/destroyTestDb; no shared paths, ports, env, or global state.
 */
import type { SQLQueryBindings, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";

import { insertQueuedTurns, } from "../integrations/harness/queue-store";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChatBranches,
  insertChats,
  insertMessageReminders,
  insertMessages,
  insertScheduledMessages,
  insertUsers,
} from "../test-utils/insert-helpers";

describe("065 hot-path indexes (final schema)", () => {
  let fixture: TestDb;
  let userId: string;
  let actorId: string;
  let chatId: string;
  let rootId: string;

  beforeEach(async () => {
    fixture = await createTestDb();
    const { db, } = fixture;

    userId = await insertUsers(db, "idx065-user", "Idx065",);
    actorId = await insertActors(db, "Idx065 Actor", { user_id: userId, actor_type: "user", },);
    chatId = await insertChats(db, "Idx065 Chat", userId,);
    rootId = await insertMessages(db, chatId, actorId, "user", "root", {
      id: "root-1",
      created_at: "2026-01-01T00:00:00.000Z",
    },);

    await insertMessages(db, chatId, actorId, "assistant", "sib0", {
      id: "sib-0",
      parent_id: rootId,
      swipe_index: 0,
      created_at: "2026-01-01T00:01:00.000Z",
    },);

    await insertMessages(db, chatId, actorId, "assistant", "sib1", {
      id: "sib-1",
      parent_id: rootId,
      swipe_index: 1,
      created_at: "2026-01-01T00:02:00.000Z",
    },);

    await insertChatBranches(db, chatId, rootId, "b1", {
      id: "branch-1",
      created_at: "2026-01-01T00:03:00.000Z",
    },);

    await insertScheduledMessages(db, chatId, userId, "later", "2026-01-02T00:00:00.000Z",);
    await insertMessageReminders(db, rootId, userId, "2026-01-03T00:00:00.000Z",);
    await insertQueuedTurns(db, [{
      id: "turn-1",
      batchId: "batch-1",
      profile: "omp",
      prompt: "p1",
      chatId,
      actorId,
      requestedBy: userId,
      requestedRole: "admin",
      createdAt: "2026-01-01T00:00:00.000Z",
    }, {
      id: "turn-2",
      batchId: "batch-2",
      profile: "omp",
      prompt: "p2",
      chatId,
      actorId,
      requestedBy: userId,
      requestedRole: "admin",
      createdAt: "2026-01-01T00:01:00.000Z",
    },],);

    await db.updateTable("harness_queue_turns",)
      .set({ status: "running", owner_slug: "inst-a", },)
      .where("id", "=", "turn-2",)
      .execute();
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  /** EXPLAIN QUERY PLAN detail lines for one statement shape. */
  function plan(sqlText: string, params: SQLQueryBindings[] = [],): string {
    const rows = fixture.sqlite.query(`EXPLAIN QUERY PLAN ${sqlText}`,).all(...params,) as { detail: string }[];
    return rows.map((row,) => row.detail).join("\n",);
  }

  // queue-store.ts:172-187 claimNextQueuedTurn: status='queued' candidate,
  // ORDER BY priority DESC, created_at ASC, id ASC LIMIT 1 inside one UPDATE.
  test("claim candidate uses idx_harness_queue_turns_status_priority without a sort", () => {
    const details = plan(
      `UPDATE harness_queue_turns
         SET status = 'running', owner_slug = ?, started_at = ?,
             attempts = attempts + 1
       WHERE status = 'queued'
         AND id = (SELECT candidate.id FROM harness_queue_turns AS candidate
                    WHERE candidate.status = 'queued'
                      AND NOT EXISTS (SELECT active.id
                                        FROM harness_queue_turns AS active
                                       WHERE active.profile = candidate.profile
                                         AND active.status = 'running')
                    ORDER BY candidate.priority DESC,
                             candidate.created_at ASC, candidate.id ASC
                    LIMIT 1)
       RETURNING *`,
      ["inst-a", "2026-01-04T00:00:00.000Z",],
    );

    expect(details,).toContain(
      "SEARCH candidate USING INDEX idx_harness_queue_turns_status_priority (status=?)",
    );

    expect(details,).not.toContain("TEMP B-TREE",);
  });

  // queue-store-reads.ts:77-82 listInterruptedTurns.
  test("interrupted-turn recovery uses idx_harness_queue_turns_status_owner", () => {
    const details = plan(
      `SELECT id FROM harness_queue_turns
        WHERE status = 'running' AND owner_slug = ?`,
      ["inst-a",],
    );

    expect(details,).toContain(
      "SEARCH harness_queue_turns USING INDEX idx_harness_queue_turns_status_owner (status=? AND owner_slug=?)",
    );
  });

  // read.ts:157-171 listMessages flat page (no active branch / pinned parent).
  test("message listing uses idx_messages_chat_visibility_created without a sort", () => {
    const details = plan(
      `SELECT * FROM messages
        WHERE chat_id = ? AND visibility = 'visible'
        ORDER BY created_at ASC LIMIT 20 OFFSET 0`,
      [chatId,],
    );

    expect(details,).toContain(
      "SEARCH messages USING INDEX idx_messages_chat_visibility_created (chat_id=? AND visibility=?)",
    );

    expect(details,).not.toContain("TEMP B-TREE",);
  });

  // read.ts:144-148 listMessages count.
  test("message count is covered by idx_messages_chat_visibility_created", () => {
    const details = plan(
      `SELECT COUNT(*) AS total FROM messages
        WHERE chat_id = ? AND visibility = 'visible'`,
      [chatId,],
    );

    expect(details,).toContain(
      "SEARCH messages USING COVERING INDEX idx_messages_chat_visibility_created (chat_id=? AND visibility=?)",
    );
  });

  // read.ts:265-273 withVariantInfo siblings, one parent on the page:
  // parent_id IN (?) + chat_id + visibility, ORDER BY swipe_index, created_at.
  test("single-parent siblings use idx_messages_parent_chat_visibility_swipe_created without a sort", () => {
    const details = plan(
      `SELECT id, parent_id, swipe_index, created_at FROM messages
        WHERE parent_id IN (?) AND chat_id = ? AND visibility = 'visible'
        ORDER BY swipe_index ASC, created_at ASC`,
      [rootId, chatId,],
    );

    expect(details,).toContain(
      "SEARCH messages USING INDEX idx_messages_parent_chat_visibility_swipe_created (parent_id=? AND chat_id=? AND visibility=?)",
    );

    expect(details,).not.toContain("TEMP B-TREE",);
  });

  // GAP (documented residual, also seen in
  // FIXED-next-wave-1221r-A.md): withVariantInfo with several parents on the
  // page (read.ts:265-273) cannot be satisfied by the parent-leading 065
  // index — a global swipe order across multiple parents is not an index
  // order — so the planner keeps idx_messages_swipe_unique and temp-sorts.
  // The no-visibility getMessageVariants shape (read.ts:319-326) likewise
  // uses swipe_unique + a temp B-tree for the last ORDER BY term. This pins
  // the actual behaviour; if a future planner/query picks the 065 index
  // here, deleting this test is the conscious upgrade, not a silent pass.
  test("multi-parent siblings fall back to idx_messages_swipe_unique (065 gap)", () => {
    const details = plan(
      `SELECT id, parent_id, swipe_index, created_at FROM messages
        WHERE parent_id IN (?, ?) AND chat_id = ? AND visibility = 'visible'
        ORDER BY swipe_index ASC, created_at ASC`,
      [rootId, "other-parent", chatId,],
    );

    expect(details,).toContain("idx_messages_swipe_unique",);
    expect(details,).not.toContain("idx_messages_parent_chat_visibility_swipe_created",);
    expect(details,).toContain("USE TEMP B-TREE FOR ORDER BY",);
  });

  // branch-list.ts:109-125 listBranchesPage first page (no cursor).
  test("branch listing uses idx_chat_branches_chat_created without a sort", () => {
    const details = plan(
      `SELECT * FROM chat_branches
        WHERE chat_id = ?
        ORDER BY created_at ASC, id ASC LIMIT 21`,
      [chatId,],
    );

    expect(details,).toContain(
      "SEARCH chat_branches USING INDEX idx_chat_branches_chat_created (chat_id=?)",
    );

    expect(details,).not.toContain("TEMP B-TREE",);
  });

  // scheduled-messages.ts:101-106 listScheduledMessages.
  test("scheduled listing uses idx_scheduled_messages_chat_send without a sort", () => {
    const details = plan(
      `SELECT * FROM scheduled_messages
        WHERE chat_id = ? ORDER BY send_at ASC`,
      [chatId,],
    );

    expect(details,).toContain(
      "SEARCH scheduled_messages USING INDEX idx_scheduled_messages_chat_send (chat_id=?)",
    );

    expect(details,).not.toContain("TEMP B-TREE",);
  });

  // reminders.ts:108-113 listReminders.
  test("reminder listing uses idx_message_reminders_user_remind without a sort", () => {
    const details = plan(
      `SELECT * FROM message_reminders
        WHERE user_id = ? ORDER BY remind_at ASC`,
      [userId,],
    );

    expect(details,).toContain(
      "SEARCH message_reminders USING INDEX idx_message_reminders_user_remind (user_id=?)",
    );

    expect(details,).not.toContain("TEMP B-TREE",);
  });
});

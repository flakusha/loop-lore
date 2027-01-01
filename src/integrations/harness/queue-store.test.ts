// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * queue-store.ts contract tests: the harness turn queue's row lifecycle —
 * enqueue (the store's own insert path, the one `queue.ts` calls), claim,
 * complete/fail/cancel, boot recovery, and the read verbs.
 *
 * Resource contract (parallel-safe): one :memory: SQLite per test via
 * createTestDb/destroyTestDb, plus a temp file with two connections for the
 * cross-process cases; no ports, no env, no sleeps.
 */
import { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout, } from "bun:test";
import { Kysely, } from "kysely";
import { existsSync, mkdtempSync, rmSync, } from "node:fs";
import { dirname, join, } from "node:path";
import { HarnessQueueErrorCode, HarnessQueueTurnStatus, } from "../../db/enums";
import { createSqliteDialect, } from "../../db/index";
import { runMigrations, } from "../../db/migrate";
import { type DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, } from "../../test-utils/insert-helpers";
import { appTmpRoot, } from "../../test-utils/tmp-root";
import {
  cancelQueuedTurn,
  cancelRunningTurn,
  claimNextQueuedTurn,
  completeQueuedTurn,
  failQueuedTurn,
  getQueuedTurn,
  type InsertQueuedTurn,
  insertQueuedTurns,
  listInterruptedTurns,
  listQueuedTurns,
  MAX_QUEUE_LIMIT,
  type QueuedTurnRow,
  queueOccupancy,
  recoverInterruptedTurns,
  setQueuedTurnPriority,
} from "./queue-store";

// Two-instance cases open a second connection to the same file DB; IO contention dominates.
setDefaultTimeout(30_000,);

const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-01-02T00:00:00.000Z";
const T2 = "2026-01-03T00:00:00.000Z";
const T3 = "2026-01-04T00:00:00.000Z";

let fixture: TestDb;
let db: TestDb["db"];
let userId: string;
let actorId: string;
let chatId: string;
let tagCounter = 0;

beforeEach(async () => {
  const tag = `qs${++tagCounter}`;
  userId = `user-queue-store-${tag}`;
  actorId = `actor-queue-store-${tag}`;
  chatId = `chat-queue-store-${tag}`;
  fixture = await createTestDb();
  db = fixture.db;

  // FK targets for the queue rows (chats.id / actors.id / users.id).
  await db.insertInto("users",).values({
    id: userId,
    username: `queue-store-${tag}`,
    display_name: "Queue Store",
    role: "solo",
    status: "active",
    settings: "{}",
  },).execute();

  await insertActors(db, "Alice", {
    id: actorId,
    actor_type: "character",
    owner_id: userId,
    agent_type: "ai",
    settings: "{}",
    import_spec: "raw",
    data_source_format: "json",
    data_raw: null,
  } as never,);

  await db.insertInto("chats",).values({
    id: chatId,
    name: "Queue Store",
    type: "direct",
    mode: "direct",
    created_by: userId,
    max_turns: null,
  } as never,).execute();
},);

afterEach(async () => {
  await destroyTestDb(fixture,);
},);

/** An enqueue-time insert pointing at this test's chat fixture. */
function turn(id: string, opts: Partial<InsertQueuedTurn> = {},): InsertQueuedTurn {
  return {
    id,
    batchId: `batch-${id}`,
    profile: "omp",
    prompt: `prompt-${id}`,
    chatId,
    actorId,
    requestedBy: userId,
    requestedRole: "admin",
    createdAt: T0,
    ...opts,
  };
}

/** The full queued row shape, for exact-shape assertions. */
function queuedRow(id: string, createdAt = T0,): QueuedTurnRow {
  return {
    id,
    batch_id: `batch-${id}`,
    profile: "omp",
    prompt: `prompt-${id}`,
    status: HarnessQueueTurnStatus.Queued,
    chat_id: chatId,
    actor_id: actorId,
    requested_by: userId,
    requested_role: "admin",
    turn_key: null,
    requested_model: null,
    priority: 0,
    deadline_at: null,
    next_attempt_at: null,
    worktree_ref: null,
    effort: null,
    persona_id: null,
    owner_slug: null,
    attempts: 0,
    result_message_id: null,
    error_code: null,
    error_message: null,
    created_at: createdAt,
    started_at: null,
    finished_at: null,
  };
}

describe("insertQueuedTurns + getQueuedTurn", () => {
  it("persists a batch as queued rows with the insert's fields", async () => {
    await insertQueuedTurns(db, [
      turn("t1",),
      turn("t2", { profile: "opencode", requestedRole: null, turnKey: "key-1", createdAt: T1, },),
    ],);

    expect(await getQueuedTurn(db, "t1",),).toEqual(queuedRow("t1",),);

    const second = await getQueuedTurn(db, "t2",);
    expect(second?.profile,).toBe("opencode",);
    expect(second?.requested_role,).toBeNull();
    expect(second?.turn_key,).toBe("key-1",);
    expect(second?.created_at,).toBe(T1,);
  });

  it("refuses a second LIVE enqueue for the same (profile, turn_key)", async () => {
    await insertQueuedTurns(db, [turn("t1", { turnKey: "dup", },),],);

    await expect(insertQueuedTurns(db, [turn("t2", { turnKey: "dup", },),],),).rejects.toMatchObject({
      name: "HarnessQueueError",
      code: "duplicate_turn_key",
    },);

    expect(await getQueuedTurn(db, "t2",),).toBeNull();
  });

  it("allows re-enqueue after the first turn reached a terminal state", async () => {
    await insertQueuedTurns(db, [turn("t1", { turnKey: "dup-terminal", },),],);
    await claimNextQueuedTurn(db, { now: T1, instanceSlug: "instance-a", },);
    expect(
      await failQueuedTurn(db, "t1", {
        errorCode: HarnessQueueErrorCode.TurnFailed,
        errorMessage: "first attempt failed",
        finishedAt: T1,
      },),
    ).toBe(1,);

    await insertQueuedTurns(db, [turn("t2", { turnKey: "dup-terminal", createdAt: T2, },),],);
    expect((await getQueuedTurn(db, "t2",))?.status,).toBe(HarnessQueueTurnStatus.Queued,);
  });

  it("persists the requested model and priority with the turn", async () => {
    await insertQueuedTurns(db, [
      turn("t-override", { requestedModel: "zai/flash", priority: 3, },),
    ],);

    const row = await getQueuedTurn(db, "t-override",);
    expect(row?.requested_model,).toBe("zai/flash",);
    expect(row?.priority,).toBe(3,);
  });

  it("persists the admission deadline with the turn", async () => {
    await insertQueuedTurns(db, [turn("t-deadline", { deadlineAt: T2, },),],);

    expect((await getQueuedTurn(db, "t-deadline",))?.deadline_at,).toBe(T2,);
  });

  it("getQueuedTurn returns null for an unknown id", async () => {
    expect(await getQueuedTurn(db, "missing",),).toBeNull();
  });

  it("persists a canonical worktree ref on the row", async () => {
    await insertQueuedTurns(db, [turn("t-wt", { worktreeRef: "feature-x", },),],);
    const row = await getQueuedTurn(db, "t-wt",);
    expect(row?.worktree_ref,).toBe("feature-x",);
    expect(await getQueuedTurn(db, "t1",),).toBeNull();
  });
});

describe("claimNextQueuedTurn", () => {
  it("claims the oldest queued row, tagging it with the claiming instance", async () => {
    await insertQueuedTurns(db, [
      turn("t-old", { createdAt: T0, },),
      turn("t-new", { createdAt: T1, },),
    ],);

    const claimed = await claimNextQueuedTurn(db, { now: T2, instanceSlug: "instance-a", },);
    expect(claimed?.id,).toBe("t-old",);
    expect(claimed?.status,).toBe(HarnessQueueTurnStatus.Running,);
    expect(claimed?.started_at,).toBe(T2,);
    expect(claimed?.attempts,).toBe(1,);
    expect(claimed?.owner_slug,).toBe("instance-a",);

    // The persisted row moved with the returned projection.
    const persisted = await getQueuedTurn(db, "t-old",);
    expect(persisted?.status,).toBe(HarnessQueueTurnStatus.Running,);
    expect(persisted?.started_at,).toBe(T2,);
    expect(persisted?.attempts,).toBe(1,);
    expect(persisted?.owner_slug,).toBe("instance-a",);
  });

  it("breaks same-timestamp ties by id", async () => {
    await insertQueuedTurns(db, [turn("t-b",), turn("t-a",),],);
    expect((await claimNextQueuedTurn(db, { now: T2, instanceSlug: "instance-a", },))?.id,).toBe("t-a",);
  });

  it("claims higher priority before an older priority-zero turn", async () => {
    await insertQueuedTurns(db, [
      turn("t-low", { profile: "omp", createdAt: T0, },),
      turn("t-high", { profile: "opencode", createdAt: T1, priority: 2, },),
    ],);

    const claim = () => claimNextQueuedTurn(db, { now: T2, instanceSlug: "instance-a", },);
    expect((await claim())?.id,).toBe("t-high",);
    expect((await claim())?.id,).toBe("t-low",);
  });

  it("keeps FIFO between two turns of equal priority", async () => {
    await insertQueuedTurns(db, [
      turn("t-first", { profile: "omp", createdAt: T0, priority: 5, },),
      turn("t-second", { profile: "opencode", createdAt: T1, priority: 5, },),
    ],);

    const claim = () => claimNextQueuedTurn(db, { now: T2, instanceSlug: "instance-a", },);
    expect((await claim())?.id,).toBe("t-first",);
    expect((await claim())?.id,).toBe("t-second",);
  });

  it("returns null on an empty queue", async () => {
    expect(await claimNextQueuedTurn(db, { now: T2, instanceSlug: "instance-a", },),).toBeNull();
  });

  it("skips queued rows whose profile already has a running row in the DB", async () => {
    await insertQueuedTurns(db, [
      turn("t-busy", { createdAt: T0, },),
      turn("t-free", { profile: "opencode", createdAt: T1, },),
    ],);

    await claimNextQueuedTurn(db, { now: T2, instanceSlug: "instance-a", },);
    expect((await claimNextQueuedTurn(db, { now: T2, instanceSlug: "instance-b", },))?.id,).toBe("t-free",);
  });

  it("returns null and mutates nothing when the queued profile is busy", async () => {
    await insertQueuedTurns(db, [turn("t1", { createdAt: T0, },), turn("t2", { createdAt: T1, },),],);
    await claimNextQueuedTurn(db, { now: T2, instanceSlug: "instance-a", },);
    expect(await claimNextQueuedTurn(db, { now: T3, instanceSlug: "instance-a", },),).toBeNull();
    expect((await getQueuedTurn(db, "t1",))?.status,).toBe(HarnessQueueTurnStatus.Running,);
    expect(await getQueuedTurn(db, "t2",),).toEqual(queuedRow("t2", T1,),);
  });

  it("cannot claim the same row twice", async () => {
    await insertQueuedTurns(db, [turn("t1",),],);
    expect(await claimNextQueuedTurn(db, { now: T2, instanceSlug: "instance-a", },),).not.toBeNull();
    expect(await claimNextQueuedTurn(db, { now: T3, instanceSlug: "instance-b", },),).toBeNull();
  });

  it("has a (profile, status) index for the DB-side exclusion", () => {
    const cols = fixture.sqlite
      .query("PRAGMA index_info(idx_harness_queue_turns_profile_status)",)
      .all() as { name: string }[];

    expect(cols.map((col,) => col.name),).toEqual(["profile", "status",],);
  });
});

describe("completeQueuedTurn / failQueuedTurn", () => {
  it("completes a turn with the assistant row it produced", async () => {
    await insertQueuedTurns(db, [turn("t1",),],);
    await claimNextQueuedTurn(db, { now: T1, instanceSlug: "instance-a", },);
    expect(await completeQueuedTurn(db, "t1", { resultMessageId: "msg-9", finishedAt: T2, },),).toBe(1,);

    const row = await getQueuedTurn(db, "t1",);
    expect(row?.status,).toBe(HarnessQueueTurnStatus.Completed,);
    expect(row?.result_message_id,).toBe("msg-9",);
    expect(row?.finished_at,).toBe(T2,);
    expect(row?.error_code,).toBeNull();
  });

  it("fails a turn with the closed refusal vocabulary", async () => {
    await insertQueuedTurns(db, [turn("t1",),],);
    await claimNextQueuedTurn(db, { now: T1, instanceSlug: "instance-a", },);
    expect(
      await failQueuedTurn(db, "t1", {
        errorCode: HarnessQueueErrorCode.RoleDenied,
        errorMessage: "role denied by the gate",
        finishedAt: T2,
      },),
    ).toBe(1,);

    const row = await getQueuedTurn(db, "t1",);
    expect(row?.status,).toBe(HarnessQueueTurnStatus.Failed,);
    expect(row?.error_code,).toBe(HarnessQueueErrorCode.RoleDenied,);
    expect(row?.error_message,).toBe("role denied by the gate",);
    expect(row?.finished_at,).toBe(T2,);
    expect(row?.result_message_id,).toBeNull();
  });

  it("leave unknown ids untouched and do not throw", async () => {
    await insertQueuedTurns(db, [turn("t1",),],);
    expect(await completeQueuedTurn(db, "ghost", { resultMessageId: "m", finishedAt: T2, },),).toBe(0,);
    expect(
      await failQueuedTurn(db, "ghost", {
        errorCode: HarnessQueueErrorCode.TurnFailed,
        errorMessage: "e",
        finishedAt: T2,
      },),
    ).toBe(0,);

    expect(await getQueuedTurn(db, "t1",),).toEqual(queuedRow("t1",),);
  });

  it("refuses to complete a turn a cancel already took", async () => {
    await insertQueuedTurns(db, [turn("t-cancel-wins",),],);
    await claimNextQueuedTurn(db, { now: T1, instanceSlug: "instance-a", },);
    expect(
      await cancelRunningTurn(db, {
        id: "t-cancel-wins",
        now: T2,
        reason: "cancelled by caller via ACP session/cancel",
      },),
    ).toBe(1,);

    // The late completion must not resurrect the cancelled row.
    expect(await completeQueuedTurn(db, "t-cancel-wins", { resultMessageId: "msg-9", finishedAt: T3, },),).toBe(0,);

    const row = await getQueuedTurn(db, "t-cancel-wins",);
    expect(row?.status,).toBe(HarnessQueueTurnStatus.Cancelled,);
    expect(row?.result_message_id,).toBeNull();
    expect(row?.finished_at,).toBe(T2,);
  });

  it("refuses to fail a turn a cancel already took", async () => {
    await insertQueuedTurns(db, [turn("t-cancel-wins-fail",),],);
    await claimNextQueuedTurn(db, { now: T1, instanceSlug: "instance-a", },);
    expect(
      await cancelRunningTurn(db, {
        id: "t-cancel-wins-fail",
        now: T2,
        reason: "cancelled by caller via ACP session/cancel",
      },),
    ).toBe(1,);

    expect(
      await failQueuedTurn(db, "t-cancel-wins-fail", {
        errorCode: HarnessQueueErrorCode.TurnFailed,
        errorMessage: "the dispatch blew up after the cancel",
        finishedAt: T3,
      },),
    ).toBe(0,);

    const row = await getQueuedTurn(db, "t-cancel-wins-fail",);
    expect(row?.status,).toBe(HarnessQueueTurnStatus.Cancelled,);
    expect(row?.error_code,).toBeNull();
    expect(row?.finished_at,).toBe(T2,);
  });

  it("refuses to cancel a turn that already completed", async () => {
    await insertQueuedTurns(db, [turn("t-complete-wins",),],);
    await claimNextQueuedTurn(db, { now: T1, instanceSlug: "instance-a", },);
    expect(await completeQueuedTurn(db, "t-complete-wins", { resultMessageId: "msg-9", finishedAt: T2, },),).toBe(1,);

    expect(
      await cancelRunningTurn(db, {
        id: "t-complete-wins",
        now: T3,
        reason: "too late",
      },),
    ).toBe(0,);

    const row = await getQueuedTurn(db, "t-complete-wins",);
    expect(row?.status,).toBe(HarnessQueueTurnStatus.Completed,);
    expect(row?.result_message_id,).toBe("msg-9",);
    expect(row?.finished_at,).toBe(T2,);
  });
});

describe("cancelQueuedTurn", () => {
  it("moves a queued turn to cancelled and reports 1", async () => {
    await insertQueuedTurns(db, [turn("t1",),],);
    expect(await cancelQueuedTurn(db, "t1", T2,),).toBe(1,);

    const row = await getQueuedTurn(db, "t1",);
    expect(row?.status,).toBe(HarnessQueueTurnStatus.Cancelled,);
    expect(row?.finished_at,).toBe(T2,);
  });

  it("refuses a running turn (no interrupt seam) and reports 0", async () => {
    await insertQueuedTurns(db, [turn("t1",),],);
    await claimNextQueuedTurn(db, { now: T2, instanceSlug: "instance-a", },);
    expect(await cancelQueuedTurn(db, "t1", T3,),).toBe(0,);
    expect((await getQueuedTurn(db, "t1",))?.status,).toBe(HarnessQueueTurnStatus.Running,);
  });

  it("is idempotent and reports 0 for cancelled or unknown ids", async () => {
    await insertQueuedTurns(db, [turn("t1",),],);
    expect(await cancelQueuedTurn(db, "t1", T2,),).toBe(1,);
    expect(await cancelQueuedTurn(db, "t1", T3,),).toBe(0,);
    expect(await cancelQueuedTurn(db, "ghost", T3,),).toBe(0,);
    expect((await getQueuedTurn(db, "t1",))?.finished_at,).toBe(T2,);
  });
});

describe("recoverInterruptedTurns", () => {
  it("fails this instance's running rows and reports the count", async () => {
    await insertQueuedTurns(db, [
      turn("t1", { createdAt: T0, },),
      turn("t2", { profile: "opencode", createdAt: T1, },),
    ],);

    await claimNextQueuedTurn(db, { now: T2, instanceSlug: "instance-a", },);
    await claimNextQueuedTurn(db, { now: T2, instanceSlug: "instance-a", },);
    await insertQueuedTurns(db, [turn("t3", { createdAt: T1, },),],);

    expect(await recoverInterruptedTurns(db, { now: T3, instanceSlug: "instance-a", },),).toBe(2,);

    const recovered = await getQueuedTurn(db, "t1",);
    expect(recovered?.status,).toBe(HarnessQueueTurnStatus.Failed,);
    expect(recovered?.error_code,).toBe(HarnessQueueErrorCode.Interrupted,);
    expect(recovered?.error_message,).toContain("process died",);
    expect(recovered?.finished_at,).toBe(T3,);

    // Queued work is untouched — only mid-flight turns were killed.
    expect((await getQueuedTurn(db, "t3",))?.status,).toBe(HarnessQueueTurnStatus.Queued,);
  });

  it("leaves another instance's running rows alone", async () => {
    await insertQueuedTurns(db, [turn("t1",),],);
    await claimNextQueuedTurn(db, { now: T2, instanceSlug: "instance-b", },);

    expect(await recoverInterruptedTurns(db, { now: T3, instanceSlug: "instance-a", },),).toBe(0,);
    expect((await getQueuedTurn(db, "t1",))?.status,).toBe(HarnessQueueTurnStatus.Running,);
  });

  it("returns 0 when nothing was running", async () => {
    await insertQueuedTurns(db, [turn("t1",),],);
    expect(await recoverInterruptedTurns(db, { now: T3, instanceSlug: "instance-a", },),).toBe(0,);
    expect((await getQueuedTurn(db, "t1",))?.status,).toBe(HarnessQueueTurnStatus.Queued,);
  });

  it("lists exactly the running rows of one owner — the sweep's own predicate", async () => {
    await insertQueuedTurns(db, [turn("t1",), turn("t2",), turn("t3",),],);
    await claimNextQueuedTurn(db, { now: T2, instanceSlug: "instance-a", },);
    await db.updateTable("harness_queue_turns",)
      .set({ status: HarnessQueueTurnStatus.Running, owner_slug: "instance-b", },)
      .where("id", "=", "t2",).execute();

    // t3 stays queued: only running rows are ever recovery candidates.
    expect(await listInterruptedTurns(db, { instanceSlug: "instance-a", },),).toEqual(["t1",],);
    expect(await listInterruptedTurns(db, { instanceSlug: "instance-b", },),).toEqual(["t2",],);
    expect(await listInterruptedTurns(db, { instanceSlug: "never-booted", },),).toEqual([],);
  });
});

describe("listQueuedTurns", () => {
  it("lists newest first (created_at desc, then id desc)", async () => {
    await insertQueuedTurns(db, [
      turn("t1", { createdAt: T0, },),
      turn("t2", { createdAt: T2, },),
      turn("t3", { createdAt: T1, },),
      turn("t4", { createdAt: T1, },),
    ],);

    expect((await listQueuedTurns(db,)).map((row,) => row.id),).toEqual(["t2", "t4", "t3", "t1",],);
  });

  it("filters by batch", async () => {
    await insertQueuedTurns(db, [turn("t1",), turn("t2",),],);
    const batchId = (await getQueuedTurn(db, "t1",))?.batch_id as string;

    expect((await listQueuedTurns(db, { batchId, },)).map((row,) => row.id),).toEqual(["t1",],);
  });

  it("bounds the page", async () => {
    await insertQueuedTurns(db, [
      turn("t1", { createdAt: T0, },),
      turn("t2", { createdAt: T1, },),
      turn("t3", { createdAt: T2, },),
    ],);

    expect((await listQueuedTurns(db, { limit: 2, },)).map((row,) => row.id),).toEqual(["t3", "t2",],);
  });

  it("caps an oversized page at the hard limit", async () => {
    await insertQueuedTurns(db, Array.from({ length: MAX_QUEUE_LIMIT + 5, }, (_, i,) => turn(`cap-${i}`,),),);

    const rows = await listQueuedTurns(db, { limit: 999_999, },);
    expect(rows,).toHaveLength(MAX_QUEUE_LIMIT,);
  });

  it("returns an empty list for an empty queue", async () => {
    expect(await listQueuedTurns(db,),).toEqual([],);
  });
});

describe("queueOccupancy", () => {
  /** Move one row off `queued` without running a turn. */
  async function setStatus(
    id: string,
    status: (typeof HarnessQueueTurnStatus)[keyof typeof HarnessQueueTurnStatus],
  ): Promise<void> {
    await db.updateTable("harness_queue_turns",).set({ status, },).where("id", "=", id,).execute();
  }

  it("counts only queued and running rows", async () => {
    await insertQueuedTurns(db, [
      turn("live-queued",),
      turn("live-running",),
      turn("done",),
      turn("dead",),
      turn("gone",),
    ],);

    await setStatus("live-running", HarnessQueueTurnStatus.Running,);
    await setStatus("done", HarnessQueueTurnStatus.Completed,);
    await setStatus("dead", HarnessQueueTurnStatus.Failed,);
    await setStatus("gone", HarnessQueueTurnStatus.Cancelled,);

    expect(await queueOccupancy(db,),).toEqual([{ profile: "omp", queued: 1, running: 1, },],);
  });

  it("groups live rows by profile", async () => {
    await insertQueuedTurns(db, [
      turn("a",),
      turn("b",),
      turn("c", { profile: "codex", },),
    ],);

    await setStatus("b", HarnessQueueTurnStatus.Running,);

    expect(await queueOccupancy(db,),).toEqual([
      { profile: "codex", queued: 1, running: 0, },
      { profile: "omp", queued: 1, running: 1, },
    ],);
  });

  it("returns an empty array when nothing is live", async () => {
    await insertQueuedTurns(db, [turn("done",),],);
    await setStatus("done", HarnessQueueTurnStatus.Completed,);

    expect(await queueOccupancy(db,),).toEqual([],);
  });
});

/** An independent connection to one file-backed DB — one per "instance". */
async function openSharedConnection(file: string,): Promise<Kysely<DB>> {
  const sqlite = new Database(file,);
  const db = new Kysely<DB>({ dialect: createSqliteDialect(sqlite,), },);
  await runMigrations(db,);
  return db;
}

interface SharedFixture {
  userId: string;
  actorId: string;
  chatId: string;
}

/** FK targets for queue rows in the file-backed DB. */
async function seedSharedFixture(database: Kysely<DB>,): Promise<SharedFixture> {
  const fixture: SharedFixture = {
    userId: "user-shared-queue",
    actorId: "actor-shared-queue",
    chatId: "chat-shared-queue",
  };

  await database.insertInto("users",).values({
    id: fixture.userId,
    username: "shared-queue",
    display_name: "Shared Queue",
    role: "solo",
    status: "active",
    settings: "{}",
  },).execute();

  await insertActors(database, "Alice", {
    id: fixture.actorId,
    actor_type: "character",
    owner_id: fixture.userId,
    agent_type: "ai",
    settings: "{}",
    import_spec: "raw",
    data_source_format: "json",
    data_raw: null,
  } as never,);

  await database.insertInto("chats",).values({
    id: fixture.chatId,
    name: "Shared Queue",
    type: "direct",
    mode: "direct",
    created_by: fixture.userId,
    max_turns: null,
  } as never,).execute();

  return fixture;
}

/** A queued row pointed at the file-backed fixture. */
function sharedTurn(
  id: string,
  fixture: SharedFixture,
  opts: Partial<InsertQueuedTurn> = {},
): InsertQueuedTurn {
  return turn(id, {
    chatId: fixture.chatId,
    actorId: fixture.actorId,
    requestedBy: fixture.userId,
    ...opts,
  },);
}

describe("multi-instance queue (two connections, one DB)", () => {
  let dir: string;
  let dbA: Kysely<DB>;
  let dbB: Kysely<DB>;
  let fixture: SharedFixture;

  beforeEach(async () => {
    dir = mkdtempSync(join(appTmpRoot("harness",), "harness-queue-store-",),);
    const file = join(dir, "loop-lore.db",);
    dbA = await openSharedConnection(file,);
    dbB = await openSharedConnection(file,);
    fixture = await seedSharedFixture(dbA,);
  },);

  afterEach(async () => {
    await dbA.destroy();
    await dbB.destroy();
    rmSync(dir, { recursive: true, force: true, },);
    expect(existsSync(dir,),).toBe(false,);
  },);

  it("keeps the shared-DB fixture under the harness app temp root", () => {
    expect(dirname(dir,),).toBe(appTmpRoot("harness",),);
  });

  it("H1: two racing claimers get one row between them; the loser gets null", async () => {
    await insertQueuedTurns(dbA, [sharedTurn("shared-1", fixture,),],);

    const [a, b,] = await Promise.all([
      claimNextQueuedTurn(dbA, { now: T2, instanceSlug: "instance-a", },),
      claimNextQueuedTurn(dbB, { now: T3, instanceSlug: "instance-b", },),
    ],);

    expect([a, b,].filter((row,) => row !== null),).toHaveLength(1,);
    const persisted = await getQueuedTurn(dbA, "shared-1",);
    expect(persisted?.status,).toBe(HarnessQueueTurnStatus.Running,);
    expect(persisted?.attempts,).toBe(1,);
    expect(persisted?.owner_slug,).toBe((a ?? b)!.owner_slug,);
  });

  it("caps active turns per requester atomically across connections", async () => {
    const batch = (prefix: string,) =>
      Array.from(
        { length: 6, },
        (_, index,) => sharedTurn(`${prefix}-${index}`, fixture,),
      );

    const outcomes = await Promise.allSettled([
      insertQueuedTurns(dbA, batch("a",), { maxActiveTurnsPerUser: 10, },),
      insertQueuedTurns(dbB, batch("b",), { maxActiveTurnsPerUser: 10, },),
    ],);

    expect(outcomes.filter((outcome,) => outcome.status === "fulfilled"),).toHaveLength(1,);
    const rejected = outcomes.find((outcome,) => outcome.status === "rejected");
    expect(rejected?.status,).toBe("rejected",);
    if (rejected?.status === "rejected") {
      expect(rejected.reason,).toMatchObject({
        name: "HarnessQueueError",
        code: "requester_cap_exceeded",
      },);
    }

    const rows = await dbA.selectFrom("harness_queue_turns",).select("id",).execute();
    expect(rows,).toHaveLength(6,);
  });

  it("H17: two instances cannot drive the same profile with separate queued rows", async () => {
    await insertQueuedTurns(dbA, [
      sharedTurn("p1", fixture, { createdAt: T0, },),
      sharedTurn("p2", fixture, { createdAt: T1, },),
    ],);

    const [a, b,] = await Promise.all([
      claimNextQueuedTurn(dbA, { now: T2, instanceSlug: "instance-a", },),
      claimNextQueuedTurn(dbB, { now: T2, instanceSlug: "instance-b", },),
    ],);

    expect([a, b,].filter((row,) => row !== null),).toHaveLength(1,);
    const rows = await Promise.all([getQueuedTurn(dbA, "p1",), getQueuedTurn(dbA, "p2",),],);
    expect(rows.filter((row,) => row?.status === HarnessQueueTurnStatus.Running),).toHaveLength(1,);
    expect(rows.filter((row,) => row?.status === HarnessQueueTurnStatus.Queued),).toHaveLength(1,);
  });

  it("H16: boot recovery fails only the booting instance's running rows", async () => {
    await insertQueuedTurns(dbA, [sharedTurn("crash", fixture,),],);
    await claimNextQueuedTurn(dbA, { now: T2, instanceSlug: "instance-a", },);

    // Instance B booting against the shared DB must not kill A's live turn.
    expect(await recoverInterruptedTurns(dbB, { now: T3, instanceSlug: "instance-b", },),).toBe(0,);
    expect((await getQueuedTurn(dbA, "crash",))?.status,).toBe(HarnessQueueTurnStatus.Running,);

    // A's own crashed turn is still failed at A's next boot.
    expect(await recoverInterruptedTurns(dbA, { now: T3, instanceSlug: "instance-a", },),).toBe(1,);
    const recovered = await getQueuedTurn(dbA, "crash",);
    expect(recovered?.status,).toBe(HarnessQueueTurnStatus.Failed,);
    expect(recovered?.error_code,).toBe(HarnessQueueErrorCode.Interrupted,);
    expect(recovered?.finished_at,).toBe(T3,);
  });

  it("boot recovery leaves pre-migration rows with no owner alone", async () => {
    await insertQueuedTurns(dbA, [sharedTurn("legacy", fixture,),],);
    await dbA.updateTable("harness_queue_turns",)
      .set({ status: HarnessQueueTurnStatus.Running, started_at: T2, },)
      .where("id", "=", "legacy",)
      .execute();

    expect(await recoverInterruptedTurns(dbA, { now: T3, instanceSlug: "instance-a", },),).toBe(0,);
    expect((await getQueuedTurn(dbA, "legacy",))?.status,).toBe(HarnessQueueTurnStatus.Running,);
  });
});

describe("setQueuedTurnPriority", () => {
  it("lands on a queued row", async () => {
    await insertQueuedTurns(db, [turn("t1", { priority: 0, },),],);

    expect(await setQueuedTurnPriority(db, "t1", 7,),).toBe(1,);
    expect((await getQueuedTurn(db, "t1",))?.priority,).toBe(7,);
  });

  it("refuses a running row", async () => {
    await insertQueuedTurns(db, [turn("t1",),],);
    await db
      .updateTable("harness_queue_turns",)
      .set({ status: HarnessQueueTurnStatus.Running, },)
      .where("id", "=", "t1",)
      .execute();

    expect(await setQueuedTurnPriority(db, "t1", 7,),).toBe(0,);
    expect((await getQueuedTurn(db, "t1",))?.priority,).toBe(0,);
  });

  it("refuses a terminal row", async () => {
    await insertQueuedTurns(db, [turn("t1",),],);
    expect(await cancelQueuedTurn(db, "t1", T1,),).toBe(1,);

    expect(await setQueuedTurnPriority(db, "t1", 7,),).toBe(0,);
    expect((await getQueuedTurn(db, "t1",))?.priority,).toBe(0,);
  });
});

describe("listQueuedTurns status filter", () => {
  it("applies the status filter before the limit", async () => {
    await insertQueuedTurns(db, [
      turn("t1", { createdAt: T0, },),
      turn("t2", { createdAt: T1, },),
      turn("t3", { createdAt: T2, },),
    ],);

    expect(await cancelQueuedTurn(db, "t2", T1,),).toBe(1,);
    await db
      .updateTable("harness_queue_turns",)
      .set({ status: HarnessQueueTurnStatus.Running, },)
      .where("id", "=", "t3",)
      .execute();

    // Newest queued first is t1; the limit must not pull in other statuses.
    expect(
      (await listQueuedTurns(db, { status: HarnessQueueTurnStatus.Queued, limit: 1, },)).map((row,) => row.id),
    ).toEqual(["t1",],);

    expect((await listQueuedTurns(db, { status: HarnessQueueTurnStatus.Cancelled, },)).map((row,) => row.id),)
      .toEqual(["t2",],);

    expect((await listQueuedTurns(db, { status: HarnessQueueTurnStatus.Running, },)).map((row,) => row.id),)
      .toEqual(["t3",],);

    expect(await listQueuedTurns(db, { status: HarnessQueueTurnStatus.Completed, },),).toEqual([],);
  });

  it("combines with the batch filter", async () => {
    await insertQueuedTurns(db, [turn("t1",), turn("t2",),],);
    await db
      .updateTable("harness_queue_turns",)
      .set({ status: HarnessQueueTurnStatus.Cancelled, },)
      .where("id", "=", "t2",)
      .execute();

    const batchId = (await getQueuedTurn(db, "t1",))?.batch_id as string;

    expect(
      (await listQueuedTurns(db, { batchId, status: HarnessQueueTurnStatus.Queued, },)).map((row,) => row.id),
    ).toEqual(["t1",],);
  });
});

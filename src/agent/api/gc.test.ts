// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Worktree GC sweep tests — finalize-immediate, idle threshold, dry-run and
 * failure-continues paths, all with injected remove/record/now seams.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { AgentTokenScope, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { NO_AGENT_TOKEN_DIGEST, type RecordAgentActionOptions, } from "../audit";
import { mintAgentToken, } from "./auth";
import {
  collectAgentWorktrees,
  DEFAULT_GC_IDLE_MS,
  DEFAULT_GC_INTERVAL_MS,
  type GcCollected,
  type RecordGcAction,
  scheduleWorktreeGc,
} from "./gc";

const HOUR_MS = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

let fixture: TestDb;
let db: Kysely<DB>;

beforeEach(async () => {
  createLogger({ level: "error", },);
  fixture = await createTestDb();
  db = fixture.db;
},);

afterEach(async () => {
  await destroyTestDb(fixture,);
},);

async function worktree(ageMs = 0,): Promise<string> {
  const id = crypto.randomUUID();
  const { hash, expiresAt, } = mintAgentToken();
  await db.insertInto("agent_tokens",).values({
    id: crypto.randomUUID(),
    token_hash: hash,
    scope: AgentTokenScope.Worktree,
    expires_at: expiresAt,
  },).execute();

  const live = await db.selectFrom("agent_tokens",).select("id",).execute();
  const tokenId = live.at(-1,)?.id as string;
  await db.insertInto("rsi_agent_worktrees",).values({
    id,
    token_id: tokenId,
    branch: `agent/${id.slice(0, 8,)}`,
    path: `/tmp/agent-${id}`,
    last_active_at: new Date(NOW - ageMs,).toISOString(),
  },).execute();

  return id;
}

function recordingAction(): { rows: RecordAgentActionOptions[]; record: RecordGcAction } {
  const rows: RecordAgentActionOptions[] = [];
  return {
    rows,
    record: async (_database, options,) => {
      rows.push(options,);
      return rows.length;
    },
  };
}

const noopRemove = async (): Promise<void> => {};

describe("collectAgentWorktrees", () => {
  test("dry-run lists candidates without removing, tombstoning or auditing", async () => {
    const staleId = await worktree(25 * HOUR_MS,);
    const freshId = await worktree(0,);
    let removes = 0;
    const { rows, record, } = recordingAction();

    const collected = await collectAgentWorktrees({
      database: db,
      cwd: "/repo",
      removeWorktree: async () => {
        removes += 1;
      },
      recordAction: record,
      now: () => NOW,
      dryRun: true,
    },);

    expect(collected,).toEqual([
      { worktreeId: staleId, path: `/tmp/agent-${staleId}`, reason: expect.stringContaining("idle",), },
    ],);

    expect(removes,).toBe(0,);
    expect(rows,).toHaveLength(0,);
    const stale = await db.selectFrom("rsi_agent_worktrees",).select("removed_at",).where("id", "=", staleId,)
      .executeTakeFirst();

    expect(stale?.removed_at,).toBeNull();
    expect(freshId,).not.toBe(staleId,);
  });

  test("only-named rows are finalized immediately regardless of idle age", async () => {
    const freshId = await worktree(0,);
    const removed: string[] = [];
    const { rows, record, } = recordingAction();

    const collected = await collectAgentWorktrees({
      database: db,
      cwd: "/repo",
      removeWorktree: async ({ path, },) => {
        removed.push(path,);
      },
      recordAction: record,
      now: () => NOW,
      only: [freshId,],
    },);

    expect(collected,).toEqual([
      { worktreeId: freshId, path: `/tmp/agent-${freshId}`, reason: "finalized", },
    ],);

    expect(removed,).toEqual([`/tmp/agent-${freshId}`,],);
    const row = await db.selectFrom("rsi_agent_worktrees",).select("removed_at",).where("id", "=", freshId,)
      .executeTakeFirst();

    expect(row?.removed_at,).not.toBeNull();
    expect(rows,).toHaveLength(1,);
    expect(rows[0],).toMatchObject({
      tokenDigest: NO_AGENT_TOKEN_DIGEST,
      action: "worktree_gc",
      result: "removed",
      worktreeId: freshId,
    },);

    expect(rows[0]?.metadata,).toContain(`agent-${freshId}`,);
  });

  test("rows past the idle threshold collect; a row at exactly idleMs does not", async () => {
    const pastThreshold = await worktree(24 * HOUR_MS + 1,);
    const atThreshold = await worktree(24 * HOUR_MS,);
    const longIdle = await worktree(25 * HOUR_MS,);
    const collected: GcCollected[] = await collectAgentWorktrees({
      database: db,
      cwd: "/repo",
      removeWorktree: noopRemove,
      recordAction: recordingAction().record,
      now: () => NOW,
    },);

    const ids = collected.map((entry,) => entry.worktreeId);
    expect(ids,).toContain(pastThreshold,);
    expect(ids,).toContain(longIdle,);
    expect(ids,).not.toContain(atThreshold,);
  });

  test("a failing removal is audited as failure and the sweep continues", async () => {
    const doomedId = await worktree(25 * HOUR_MS,);
    const survivingId = await worktree(25 * HOUR_MS,);
    const { rows, record, } = recordingAction();

    const collected = await collectAgentWorktrees({
      database: db,
      cwd: "/repo",
      removeWorktree: async ({ path, },) => {
        if (path.includes(doomedId,)) { throw new Error("worktree locked",); }
      },
      recordAction: record,
      now: () => NOW,
    },);

    expect(collected.map((entry,) => entry.worktreeId),).toEqual([doomedId, survivingId,],);
    const doomed = collected.find((entry,) => entry.worktreeId === doomedId);
    expect(doomed?.reason,).toContain("removal failed",);
    expect(doomed?.reason,).toContain("worktree locked",);
    expect(rows,).toHaveLength(2,);
    expect(rows[0],).toMatchObject({ result: "failure", worktreeId: doomedId, },);
    expect(rows[1],).toMatchObject({ result: "removed", worktreeId: survivingId, },);
    const stillLive = await db.selectFrom("rsi_agent_worktrees",).select("removed_at",)
      .where("id", "=", doomedId,).executeTakeFirst();

    expect(stillLive?.removed_at,).toBeNull();
    const gone = await db.selectFrom("rsi_agent_worktrees",).select("removed_at",)
      .where("id", "=", survivingId,).executeTakeFirst();

    expect(gone?.removed_at,).not.toBeNull();
  });

  test("already-tombstoned rows are never candidates", async () => {
    const id = await worktree(25 * HOUR_MS,);
    await db.updateTable("rsi_agent_worktrees",).set({
      removed_at: new Date(NOW - HOUR_MS,).toISOString(),
    },).where("id", "=", id,).execute();

    let removes = 0;

    const collected = await collectAgentWorktrees({
      database: db,
      cwd: "/repo",
      removeWorktree: async () => {
        removes += 1;
      },
      recordAction: recordingAction().record,
      now: () => NOW,
    },);

    expect(collected,).toEqual([],);
    expect(removes,).toBe(0,);
  });
});

describe("gc module surface", () => {
  test("the default idle threshold is exported", () => {
    expect(DEFAULT_GC_IDLE_MS,).toBe(24 * 60 * 60 * 1000,);
  });

  test("the default sweep interval is exported", () => {
    expect(DEFAULT_GC_INTERVAL_MS,).toBe(60 * 60 * 1000,);
  });
});

describe("scheduleWorktreeGc", () => {
  test("sweeps on the timer with the configured interval", async () => {
    const staleId = await worktree(25 * HOUR_MS,);
    let callback: (() => void) | undefined;
    let intervalMs: number | undefined;

    const stop = scheduleWorktreeGc({
      database: db,
      cwd: "/repo",
      removeWorktree: noopRemove,
      recordAction: recordingAction().record,
      now: () => NOW,
      intervalMs: 1234,
      setIntervalFn: (fn, ms,) => {
        callback = fn;
        intervalMs = ms;
        return {
          unref() {},
        } as unknown as ReturnType<typeof setInterval>;
      },
    },);

    expect(intervalMs,).toBe(1234,);
    callback?.();
    await new Promise((resolve,) => setTimeout(resolve, 0,));

    const row = await db.selectFrom("rsi_agent_worktrees",).select("removed_at",)
      .where("id", "=", staleId,).executeTakeFirst();

    expect(row?.removed_at,).not.toBeNull();
    stop();
  });
});

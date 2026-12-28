// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { type Kysely, } from "kysely";
import { existsSync, mkdirSync, mkdtempSync, rmSync, } from "node:fs";
import { join, } from "node:path";
import { type HarnessAcpConfig, } from "../../config/schema/harness";
import { type DB, } from "../../db/schema";
import { GENERATION_PAUSED_KEY, } from "../../generation/global-hold";
import { resetExecLogPath, setExecLogPath, } from "../../harness/exec-log";
import { type Logger, setGlobalLogger, } from "../../logger";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, } from "../../test-utils/insert-helpers";
import { appTmpRoot, } from "../../test-utils/tmp-root";
import { HarnessAcpError, } from "./adapter-types";
import { initHarnessAdminSettings, resetHarnessAdminSettings, } from "./admin-settings";
import {
  createHarnessTurnQueue,
  type HarnessQueueDispatch,
  type HarnessQueueTurnSpec,
  type HarnessTurnQueue,
  resetHarnessTurnQueue,
} from "./queue";
import {
  createHarnessRuntime,
  type HarnessRuntime,
  resetHarnessRuntime,
} from "./runtime";

let fixture: TestDb;
let userId: string;
let actorId: string;
let chatId: string;
let tag = "";
let idCounter = 0;
let queue: HarnessTurnQueue;
let stub: ReturnType<typeof stubDispatch>;
let execLog: string;

const FAKE_RUNTIME = {} as HarnessRuntime;

async function flush(): Promise<void> {
  await new Promise<void>((resolve,) => setImmediate(resolve,));
}

function stubDispatch(): {
  dispatch: HarnessQueueDispatch;
  calls: DispatchHarnessTurnOptions[];
  settle: (prompt: string, messageId: string,) => void;
  fail: (prompt: string, error: Error,) => void;
  waitForCalls: (n: number,) => Promise<void>;
} {
  const calls: DispatchHarnessTurnOptions[] = [];
  const gates = new Map<string, Array<(verdict: Promise<DispatchHarnessTurnOutcome>,) => void>>();
  const waiters: Array<() => void> = [];
  const dispatch: HarnessQueueDispatch = (options,) => {
    calls.push(options,);
    for (const notify of waiters.splice(0, waiters.length,)) { notify(); }
    return new Promise<DispatchHarnessTurnOutcome>((resolve, reject,) => {
      const q = gates.get(options.prompt,) ?? [];
      q.push((verdict,) => verdict.then(resolve, reject,));
      gates.set(options.prompt, q,);
    },);
  };

  return {
    dispatch,
    calls,
    settle(prompt, messageId,) {
      const q = gates.get(prompt,)!;
      q.shift()!(Promise.resolve({ turn: {} as DispatchHarnessTurnOutcome["turn"], messageId, },),);
    },
    fail(prompt, error,) {
      const q = gates.get(prompt,)!;
      q.shift()!((async () => {
        throw error;
      })(),);
    },
    async waitForCalls(n: number,) {
      while (calls.length < n) {
        await new Promise<void>((resolve,) => {
          waiters.push(resolve,);
        },);
      }
    },
  };
}

type DispatchHarnessTurnOptions = Parameters<HarnessQueueDispatch>[0];
type DispatchHarnessTurnOutcome = Awaited<ReturnType<HarnessQueueDispatch>>;

function spec(profile: string, prompt: string, extra: Partial<HarnessQueueTurnSpec> = {},): HarnessQueueTurnSpec {
  return { profile, prompt, chatId, actorId, ...extra, };
}

async function rowsByPrompt(): Promise<
  Map<
    string,
    {
      status: string;
      error_code: string | null;
      result_message_id: string | null;
      attempts: number;
      next_attempt_at: string | null;
      error_message: string | null;
    }
  >
> {
  const rows = await fixture.db.selectFrom("harness_queue_turns",).selectAll().execute();
  return new Map(rows.map((row,) => [row.prompt, {
    status: row.status,
    error_code: row.error_code,
    result_message_id: row.result_message_id,
    attempts: row.attempts,
    next_attempt_at: row.next_attempt_at,
    error_message: row.error_message,
  },]),);
}

const noRetryRateLimit = {
  urgent: {
    enabled: true,
    maxAttempts: 1,
    baseDelayMs: 0,
    maxDelayMs: 0,
    jitterRatio: 0,
    respectResetAt: true,
    maxTotalWaitMs: 0,
  },
  normal: {
    enabled: true,
    maxAttempts: 1,
    baseDelayMs: 0,
    maxDelayMs: 0,
    jitterRatio: 0,
    respectResetAt: true,
    maxTotalWaitMs: 0,
  },
  background: {
    enabled: true,
    maxAttempts: 1,
    baseDelayMs: 0,
    maxDelayMs: 0,
    jitterRatio: 0,
    respectResetAt: true,
    maxTotalWaitMs: 0,
  },
};

const fastRetryRateLimit = {
  urgent: {
    enabled: true,
    maxAttempts: 3,
    baseDelayMs: 0,
    maxDelayMs: 0,
    jitterRatio: 0,
    respectResetAt: true,
    maxTotalWaitMs: 10_000,
  },
  normal: {
    enabled: true,
    maxAttempts: 3,
    baseDelayMs: 0,
    maxDelayMs: 0,
    jitterRatio: 0,
    respectResetAt: true,
    maxTotalWaitMs: 10_000,
  },
  background: {
    enabled: true,
    maxAttempts: 4,
    baseDelayMs: 0,
    maxDelayMs: 0,
    jitterRatio: 0,
    respectResetAt: true,
    maxTotalWaitMs: 10_000,
  },
};

beforeEach(async () => {
  tag = `qrl${++idCounter}`;
  userId = `user-${tag}`;
  actorId = `actor-${tag}`;
  chatId = `chat-${tag}`;
  fixture = await createTestDb();
  await fixture.db.insertInto("users",).values({
    id: userId,
    username: `u-${tag}`,
    display_name: "Q",
    role: "solo",
    status: "active",
    settings: "{}",
  },).execute();

  await insertActors(fixture.db, "A", {
    id: actorId,
    actor_type: "character",
    owner_id: userId,
    agent_type: "ai",
    settings: "{}",
    import_spec: "raw",
    data_source_format: "json",
    data_raw: null,
  } as never,);

  await fixture.db.insertInto("chats",).values({
    id: chatId,
    name: "Harness Queue",
    type: "direct",
    mode: "direct",
    created_by: userId,
    max_turns: null,
  } as never,).execute();

  stub = stubDispatch();
  queue = createHarnessTurnQueue({
    database: fixture.db,
    runtime: () => FAKE_RUNTIME,
    dispatch: stub.dispatch,
    maxConcurrent: 1,
    rateLimit: fastRetryRateLimit,
  },);

  execLog = join(mkdtempSync(join(appTmpRoot("harness",), "harness-qrl-",),), "exec-log.ndjson",);
  setExecLogPath(execLog,);
  resetHarnessAdminSettings();
  resetHarnessRuntime();
  resetHarnessTurnQueue();
  setGlobalLogger(null as unknown as Logger,);
},);

afterEach(async () => {
  resetHarnessTurnQueue();
  resetHarnessRuntime();
  resetHarnessAdminSettings();
  resetExecLogPath();
  setGlobalLogger(null as unknown as Logger,);
  await destroyTestDb(fixture,);
},);

describe("harness queue rate-limit retry", () => {
  it("retries a rate-limit failure and completes on next attempt", async () => {
    await queue.enqueue({ requestedBy: userId, requestedRole: "admin", turns: [spec("p1", "hello",),], },);
    await stub.waitForCalls(1,);
    stub.fail("hello", Object.assign(new Error("429 rate limit",), { statusCode: 429, retryAfter: 0, },),);

    await stub.waitForCalls(2,);
    stub.settle("hello", "msg-1",);
    await queue.idle();

    const row = (await rowsByPrompt()).get("hello",)!;
    expect(row.status,).toBe("completed",);
    expect(row.result_message_id,).toBe("msg-1",);
    expect(row.attempts,).toBe(2,);
    expect(row.error_code,).toBeNull();
  });

  it("fails terminally when rate-limit attempts are exhausted", async () => {
    await queue.enqueue({ requestedBy: userId, requestedRole: "admin", turns: [spec("p1", "again",),], },);

    await stub.waitForCalls(1,);
    stub.fail("again", Object.assign(new Error("429",), { statusCode: 429, retryAfter: 0, },),);
    await stub.waitForCalls(2,);
    stub.fail("again", Object.assign(new Error("429",), { statusCode: 429, retryAfter: 0, },),);
    await stub.waitForCalls(3,);
    stub.fail("again", Object.assign(new Error("429",), { statusCode: 429, retryAfter: 0, },),);
    await queue.idle();

    const row = (await rowsByPrompt()).get("again",)!;
    expect(row.status,).toBe("failed",);
    expect(row.error_code,).toBe("turn_failed",);
    expect(row.attempts,).toBe(3,);
  });

  it("does not retry non-rate-limit failures", async () => {
    await queue.enqueue({ requestedBy: userId, requestedRole: "admin", turns: [spec("p1", "plain",),], },);
    await stub.waitForCalls(1,);
    stub.fail("plain", new Error("socket hang up",),);
    await queue.idle();

    const row = (await rowsByPrompt()).get("plain",)!;
    expect(row.status,).toBe("failed",);
    expect(row.attempts,).toBe(1,);
    expect(stub.calls.length,).toBe(1,);
  });

  it("does not retry proven-side-effect failures", async () => {
    await queue.enqueue({ requestedBy: userId, requestedRole: "admin", turns: [spec("p1", "sidefx",),], },);
    await stub.waitForCalls(1,);
    stub.fail("sidefx", new HarnessAcpError("provider", "429", { sideEffects: { toolCalls: 1, toolResults: 0, }, },),);
    await queue.idle();

    const row = (await rowsByPrompt()).get("sidefx",)!;
    expect(row.status,).toBe("failed",);
    expect(row.attempts,).toBe(1,);
    expect(stub.calls.length,).toBe(1,);
  });

  it("does not retry when deadline would be exceeded by retry delay", async () => {
    const q = createHarnessTurnQueue({
      database: fixture.db,
      runtime: () => FAKE_RUNTIME,
      dispatch: stub.dispatch,
      maxConcurrent: 1,
      rateLimit: {
        urgent: {
          enabled: true,
          maxAttempts: 3,
          baseDelayMs: 60_000,
          maxDelayMs: 60_000,
          jitterRatio: 0,
          respectResetAt: true,
          maxTotalWaitMs: 60_000,
        },
        normal: {
          enabled: true,
          maxAttempts: 3,
          baseDelayMs: 60_000,
          maxDelayMs: 60_000,
          jitterRatio: 0,
          respectResetAt: true,
          maxTotalWaitMs: 60_000,
        },
        background: {
          enabled: true,
          maxAttempts: 3,
          baseDelayMs: 60_000,
          maxDelayMs: 60_000,
          jitterRatio: 0,
          respectResetAt: true,
          maxTotalWaitMs: 60_000,
        },
      },
    },);

    await q.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [spec("p1", "deadline", { deadline: new Date(Date.now() + 1_000,).toISOString(), },),],
    },);

    await stub.waitForCalls(1,);
    stub.fail("deadline", Object.assign(new Error("429",), { statusCode: 429, retryAfter: 60, },),);
    await q.idle();

    const row = (await rowsByPrompt()).get("deadline",)!;
    expect(row.status,).toBe("failed",);
    expect(row.attempts,).toBe(1,);
  });

  it("selects urgency policy by priority (urgent vs background)", async () => {
    // urgent: maxAttempts 1 (no retry). background: maxAttempts 3 (retry).
    const q = createHarnessTurnQueue({
      database: fixture.db,
      runtime: () => FAKE_RUNTIME,
      dispatch: stub.dispatch,
      maxConcurrent: 1,
      rateLimit: {
        urgent: {
          enabled: true,
          maxAttempts: 1,
          baseDelayMs: 0,
          maxDelayMs: 0,
          jitterRatio: 0,
          respectResetAt: true,
          maxTotalWaitMs: 0,
        },
        normal: {
          enabled: true,
          maxAttempts: 1,
          baseDelayMs: 0,
          maxDelayMs: 0,
          jitterRatio: 0,
          respectResetAt: true,
          maxTotalWaitMs: 0,
        },
        background: {
          enabled: true,
          maxAttempts: 3,
          baseDelayMs: 0,
          maxDelayMs: 0,
          jitterRatio: 0,
          respectResetAt: true,
          maxTotalWaitMs: 10_000,
        },
      },
    },);

    await q.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [spec("p1", "urgent-turn", { priority: 1, },),],
    },);
    await stub.waitForCalls(1,);
    stub.fail("urgent-turn", Object.assign(new Error("429",), { statusCode: 429, retryAfter: 0, },),);
    await q.idle();

    const urgent = (await rowsByPrompt()).get("urgent-turn",)!;
    expect(urgent.status,).toBe("failed",);
    expect(urgent.attempts,).toBe(1,);

    // background on a different profile so it is not blocked.
    await q.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [spec("p2", "bg-turn", { priority: -1, },),],
    },);
    await stub.waitForCalls(2,);
    stub.fail("bg-turn", Object.assign(new Error("429",), { statusCode: 429, retryAfter: 0, },),);
    await stub.waitForCalls(3,);
    stub.settle("bg-turn", "msg-bg",);
    await q.idle();

    const bg = (await rowsByPrompt()).get("bg-turn",)!;
    expect(bg.status,).toBe("completed",);
    expect(bg.attempts,).toBe(2,);
  });
});

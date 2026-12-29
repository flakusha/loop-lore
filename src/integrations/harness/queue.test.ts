// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Queue service tests (TASK-harness-multi-agent-turn-queue).
 *
 * Resource contract (parallel-safe): ONE in-memory migrated DB per test (its
 * own user/actor/chat ids), a stub dispatch seam whose turns the test settles
 * by hand (caller-held promise gates — exact ordering, no sleeps), and the
 * process-shared singletons reset around EVERY test in beforeEach/afterEach:
 * resetHarnessTurnQueue (queue singleton), resetHarnessRuntime +
 * resetHarnessAdminSettings + resetExecLogPath (the integration e2e's temp
 * exec-log). The queue's drain machinery is per-INSTANCE, so one instance's
 * parked gates cannot hang another's idle(); every test settles everything
 * it enqueues, so no gates leak into sibling tests. The end-to-end and
 * authorization tests run the REAL dispatchHarnessTurn over in-memory fake
 * adapters and a temp exec-log file (reset afterwards). No child process,
 * no ports, no fixed
 * paths — order-independent under the parallel runner.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { type Kysely, } from "kysely";
import { existsSync, mkdirSync, mkdtempSync, rmSync, } from "node:fs";
import { dirname, join, } from "node:path";
import { setConfig, } from "../../admin/config";
import { type HarnessAcpConfig, } from "../../config/schema/harness";
import { type DB, } from "../../db/schema";
import { GENERATION_PAUSED_KEY, } from "../../generation/global-hold";
import { resetExecLogPath, setExecLogPath, } from "../../harness/exec-log";
import { getLogger, type Logger, setGlobalLogger, } from "../../logger";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, } from "../../test-utils/insert-helpers";
import { appTmpRoot, } from "../../test-utils/tmp-root";
import { initHarnessAdminSettings, resetHarnessAdminSettings, } from "./admin-settings";
import {
  dispatchHarnessTurn,
  type DispatchHarnessTurnOptions,
  type DispatchHarnessTurnOutcome,
  HarnessDispatchError,
} from "./dispatch";
import { fakeFactory, } from "./fakes";
import {
  createHarnessTurnQueue,
  getHarnessTurnQueue,
  type HarnessQueueDispatch,
  HarnessQueueError,
  type HarnessQueueTurnSpec,
  type HarnessTurnQueue,
  initHarnessTurnQueue,
  resetHarnessTurnQueue,
} from "./queue";
import { insertQueuedTurns, } from "./queue-store";
import {
  createHarnessRuntime,
  getHarnessRuntime,
  type HarnessRuntime,
  initHarnessRuntime,
  resetHarnessRuntime,
} from "./runtime";
import { createSharedAdmissionBudget, } from "./shared-admission-budget";

import { setTurnWorktreeListerForTests, } from "./repo-access/principal-scope";

/**
 * Queue service tests (TASK-harness-multi-agent-turn-queue).
 *
 * Resource contract (parallel-safe): ONE in-memory migrated DB per test (its
 * own user/actor/chat ids), a stub dispatch seam whose turns the test settles
 * by hand (caller-held promise gates — exact ordering, no sleeps), and the
 * process-shared singletons reset around EVERY test in beforeEach/afterEach:
 * resetHarnessTurnQueue (queue singleton), resetHarnessRuntime +
 * resetHarnessAdminSettings + resetExecLogPath (the integration e2e's temp
 * exec-log). The queue's drain machinery is per-INSTANCE, so one instance's
 * parked gates cannot hang another's idle(); every test settles everything
 * it enqueues, so no gates leak into sibling tests. The end-to-end and
 * authorization tests run the REAL dispatchHarnessTurn over in-memory fake
 * no ports, no fixed
 * paths — order-independent under the parallel runner.
 */

let fixture: TestDb;
let userId: string;
let actorId: string;
let chatId: string;
let tag = "";
let idCounter = 0;

let queue: HarnessTurnQueue;
let stub: ReturnType<typeof stubDispatch>;
let execLog: string;

/** Repo roots whose lister override this file installed. */
const listerRoots: string[] = [];
/** The runtime is only an enqueue-time gate for the stub; never touched. */
const FAKE_RUNTIME = {} as HarnessRuntime;

/** One macro-task turn: the whole claim/complete chain is microtasks, so a
 * single event-loop turn deterministically flushes it. No timed waits. */
async function flush(): Promise<void> {
  await new Promise<void>((resolve,) => setImmediate(resolve,));
}

/**
 * A dispatch stub whose in-flight turns the test settles by hand: the queue
 * claims a turn, the stub parks its promise until `settle`/`fail` names the
 * prompt — ordering is exact, there are no sleeps.
 */
function stubDispatch(): {
  dispatch: HarnessQueueDispatch;
  calls: DispatchHarnessTurnOptions[];
  settle: (prompt: string, messageId: string,) => void;
  fail: (prompt: string, error: Error,) => void;
  waitForCall: () => Promise<void>;
  waitForCalls: (n: number,) => Promise<void>;
} {
  const calls: DispatchHarnessTurnOptions[] = [];
  const gates = new Map<string, Array<(verdict: Promise<DispatchHarnessTurnOutcome>,) => void>>();
  const waiters: Array<() => void> = [];
  const dispatch: HarnessQueueDispatch = (options,) => {
    calls.push(options,);
    for (const notify of waiters.splice(0, waiters.length,)) { notify(); }
    return new Promise<DispatchHarnessTurnOutcome>((resolve, reject,) => {
      const queue = gates.get(options.prompt,) ?? [];
      queue.push((verdict,) => verdict.then(resolve, reject,));
      gates.set(options.prompt, queue,);
    },);
  };

  return {
    dispatch,
    calls,
    settle(prompt, messageId,) {
      const queue = gates.get(prompt,)!;
      queue.shift()!(Promise.resolve({ turn: {} as DispatchHarnessTurnOutcome["turn"], messageId, },),);
    },
    fail(prompt, error,) {
      const queue = gates.get(prompt,)!;
      queue.shift()!((async () => {
        throw error;
      })(),);
    },
    async waitForCall() {
      if (calls.length > 0) { return; }
      await new Promise<void>((resolve,) => {
        waiters.push(resolve,);
      },);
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

/** The ACP config the integration test seeds the admin store/runtime with. */
function acpConfig(): HarnessAcpConfig {
  return {
    enabled: true,
    profiles: [
      {
        name: "omp",
        command: ["omp",],
        fs: false,
        tiers: { fast: { model: "zai/flash", capabilities: ["tools",], }, },
        tosGrayzoneAcknowledged: true,
      },
    ],
  };
}

/** A one-turn spec against this test's chat fixture. */
function spec(profile: string, prompt: string, turnKey?: string,): HarnessQueueTurnSpec {
  return { profile, prompt, chatId, actorId, turnKey, };
}

/** The queue rows this test currently has, keyed by prompt. */
async function rowsByPrompt(): Promise<
  Map<string, { status: string; error_code: string | null; result_message_id: string | null; attempts: number }>
> {
  const rows = await fixture.db.selectFrom("harness_queue_turns",).selectAll().execute();
  return new Map(rows.map((row,) => [row.prompt, {
    status: row.status,
    error_code: row.error_code,
    result_message_id: row.result_message_id,
    attempts: row.attempts,
  },]),);
}

/** A database whose every UPDATE explodes — the pump's claim rejects. */
function explodingDatabase(database: Kysely<DB>,): Kysely<DB> {
  return new Proxy(database, {
    get(target, property,) {
      if (property === "updateTable") {
        return () => {
          throw new Error("claim exploded",);
        };
      }

      // The pump's claim now runs inside a transaction; the fake must explode
      // there too or the real DB would be reached through the proxy.
      if (property === "transaction") {
        return () => {
          throw new Error("claim exploded",);
        };
      }

      const value = Reflect.get(target, property,);
      return typeof value === "function" ? value.bind(target,) : value;
    },
  },);
}

/** Run `body` under a root logger that records `error` messages; restores the prior root. */
async function withErrorLog(body: (errors: string[],) => Promise<void>,): Promise<void> {
  const errors: string[] = [];
  const recorder = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: (message: string | Record<string, unknown>,) => {
      errors.push(String(message,),);
    },
    child: () => recorder,
  } as unknown as Logger;

  let prior: Logger | null = null;
  try {
    prior = getLogger();
  } catch { /* no root logger was composed */ }

  setGlobalLogger(recorder,);
  try {
    await body(errors,);
  } finally {
    setGlobalLogger(prior as Logger,);
  }
}

beforeEach(async () => {
  tag = `q${++idCounter}`;
  userId = `user-harness-queue-${tag}`;
  actorId = `actor-harness-queue-${tag}`;
  chatId = `chat-harness-queue-${tag}`;
  fixture = await createTestDb();

  await fixture.db.insertInto("users",).values({
    id: userId,
    username: `harness-queue-${tag}`,
    display_name: "Harness Queue",
    role: "solo",
    status: "active",
    settings: "{}",
  },).execute();

  await insertActors(fixture.db, "Alice", {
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
  queue = createHarnessTurnQueue({ database: fixture.db, runtime: () => FAKE_RUNTIME, dispatch: stub.dispatch, },);
},);

afterEach(async () => {
  resetHarnessTurnQueue();
  resetHarnessRuntime();
  resetHarnessAdminSettings();
  resetExecLogPath();
  for (const root of listerRoots.splice(0, listerRoots.length,)) {
    setTurnWorktreeListerForTests(null, root,);
  }

  if (execLog) {
    const fixtureDir = dirname(execLog,);
    rmSync(fixtureDir, { recursive: true, force: true, },);
    expect(existsSync(fixtureDir,),).toBe(false,);
    execLog = "";
  }

  await destroyTestDb(fixture,);
},);

describe("enqueue", () => {
  it("refuses an empty batch", async () => {
    try {
      await queue.enqueue({ requestedBy: userId, requestedRole: "admin", turns: [], },);
      expect.unreachable();
    } catch (error) {
      expect(error,).toBeInstanceOf(HarnessQueueError,);
      expect((error as HarnessQueueError).code,).toBe("empty_batch",);
    }
  });

  it("persists the model/priority and forwards them to dispatch", async () => {
    await queue.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [{ ...spec("omp", "urgent",), model: "zai/flash", priority: 3, },],
    },);

    await flush();

    expect(stub.calls[0],).toMatchObject({
      prompt: "urgent",
      requestedModel: "zai/flash",
      priority: 3,
    },);

    const row = await fixture.db
      .selectFrom("harness_queue_turns",)
      .select(["requested_model", "priority",],)
      .where("prompt", "=", "urgent",)
      .executeTakeFirst();

    expect(row,).toEqual({ requested_model: "zai/flash", priority: 3, },);

    stub.settle("urgent", "msg-urgent",);
    await queue.idle();
  });

  it("persists persona_id and forwards it to dispatch", async () => {
    const personaId = `persona-${tag}`;
    await fixture.db.insertInto("personas",).values({
      id: personaId,
      user_id: userId,
      name: "Ada",
      description: "Speaks in short sentences.",
    },).execute();

    await queue.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [{ ...spec("omp", "urgent",), personaId, },],
    },);

    await flush();

    // The operator prompt is persisted verbatim; rendering the voice is
    // dispatch's job, so the stub sees the reference, not a folded prompt.
    expect(stub.calls[0],).toMatchObject({ prompt: "urgent", personaId, },);
    const row = await fixture.db
      .selectFrom("harness_queue_turns",)
      .select(["prompt", "persona_id",],)
      .where("persona_id", "=", personaId,)
      .executeTakeFirst();

    expect(row,).toEqual({ prompt: "urgent", persona_id: personaId, },);

    stub.settle("urgent", "msg-persona",);
    await queue.idle();
  });

  it("dispatches the operator prompt unchanged when no persona is set", async () => {
    await queue.enqueue({ requestedBy: userId, requestedRole: "admin", turns: [spec("omp", "plain",),], },);
    await flush();

    expect(stub.calls[0],).toMatchObject({ prompt: "plain", personaId: undefined, },);
    const row = await fixture.db
      .selectFrom("harness_queue_turns",)
      .select(["prompt", "persona_id",],)
      .where("prompt", "=", "plain",)
      .executeTakeFirst();

    expect(row,).toEqual({ prompt: "plain", persona_id: null, },);

    stub.settle("plain", "msg-plain",);
    await queue.idle();
  });

  it("refuses to enqueue while the integration is disabled", async () => {
    const disabled = createHarnessTurnQueue({ database: fixture.db, runtime: () => null, dispatch: stub.dispatch, },);
    try {
      await disabled.enqueue({ requestedBy: userId, requestedRole: "admin", turns: [spec("omp", "never",),], },);
      expect.unreachable();
    } catch (error) {
      expect(error,).toBeInstanceOf(HarnessQueueError,);
      expect((error as HarnessQueueError).code,).toBe("harness_disabled",);
    }

    expect(stub.calls,).toHaveLength(0,);
  });
});

describe("batch run", () => {
  it("runs a batch to completion and lands the outcome on the rows", async () => {
    const batch = await queue.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [spec("a", "first", "tk-1",), spec("b", "second",),],
    },);

    expect(batch.turnIds,).toHaveLength(2,);

    // flush = one event-loop turn: the claim pass is all microtasks, so the
    // gated dispatches are parked and counted here. idle() would hang — it
    // waits for the TURN results, which only `settle` produces.
    await flush();
    // Both claims went out at once (two profiles, cap 2), both are running.
    expect(stub.calls,).toHaveLength(2,);
    expect((await rowsByPrompt()).get("first",)?.status,).toBe("running",);
    expect((await rowsByPrompt()).get("second",)?.status,).toBe("running",);

    // The dispatch runs under the ENQUEUEING principal with the stored binding.
    // Call order within the batch is FIFO per profile; same-second batches are
    // tie-broken by row id (a uuid), so find by prompt, not by index.
    const firstCall = stub.calls.find((call,) => call.prompt === "first");
    const secondCall = stub.calls.find((call,) => call.prompt === "second");
    expect(firstCall?.userId,).toBe(userId,);
    expect(firstCall?.role,).toBe("admin",);
    expect(firstCall?.chatId,).toBe(chatId,);
    expect(firstCall?.actorId,).toBe(actorId,);
    expect(firstCall?.turnKey,).toBe("tk-1",);
    expect(secondCall?.turnKey,).toBeUndefined();

    stub.settle("first", "msg-1",);
    stub.settle("second", "msg-2",);
    await queue.idle();

    const rows = await rowsByPrompt();
    expect(rows.get("first",),).toEqual({
      status: "completed",
      error_code: null,
      result_message_id: "msg-1",
      attempts: 1,
    },);

    expect(rows.get("second",),).toEqual({
      status: "completed",
      error_code: null,
      result_message_id: "msg-2",
      attempts: 1,
    },);
  });

  it("honors one shared admission ceiling across profiles", async () => {
    const budget = createSharedAdmissionBudget(1,);
    const limited = createHarnessTurnQueue({
      database: fixture.db,
      runtime: () => FAKE_RUNTIME,
      dispatch: stub.dispatch,
      budget,
    },);

    await limited.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [spec("a", "first",), spec("b", "second",),],
    },);

    await flush();
    expect(stub.calls.map((call,) => call.prompt),).toEqual(["first",],);
    expect(budget.inUse,).toBe(1,);

    stub.settle("first", "msg-1",);
    await flush();
    await flush();
    expect(stub.calls.map((call,) => call.prompt),).toEqual(["first", "second",],);
    stub.settle("second", "msg-2",);
    await limited.idle();
  });

  it("serializes turns on one profile and fans out across profiles", async () => {
    const single = createHarnessTurnQueue({
      database: fixture.db,
      runtime: () => FAKE_RUNTIME,
      dispatch: stub.dispatch,
      maxConcurrent: 2,
    },);

    await single.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [spec("p1", "one",), spec("p1", "two",), spec("p2", "three",),],
    },);

    await flush();

    // p1 is busy with "one", so only "one" and "three" claimed; "two" waits.
    expect(stub.calls,).toHaveLength(2,);
    expect(stub.calls.map((call,) => call.prompt),).toEqual(["one", "three",],);

    stub.settle("one", "msg-1",);
    await flush();
    // "one" finished, so "two" (same profile, FIFO) is claimed next.
    expect(stub.calls,).toHaveLength(3,);
    expect(stub.calls[2]?.prompt,).toBe("two",);

    stub.settle("two", "msg-2",);
    stub.settle("three", "msg-3",);
    await single.idle();

    const rows = await rowsByPrompt();
    expect([...rows.values(),].every((row,) => row.status === "completed"),).toBe(true,);
  });

  it("a failed dispatch is terminal with the dispatch's refusal code", async () => {
    await queue.enqueue({ requestedBy: userId, requestedRole: "admin", turns: [spec("omp", "broken",),], },);
    await flush();

    stub.fail("broken", new HarnessDispatchError("profile_unknown", "no such profile",),);
    await queue.idle();

    const row = (await rowsByPrompt()).get("broken",);
    expect(row?.status,).toBe("failed",);
    expect(row?.error_code,).toBe("profile_unknown",);
    expect(row?.result_message_id,).toBeNull();

    // Terminal: no retry pass ever re-claims the row.
    await flush();
    expect(stub.calls,).toHaveLength(1,);
  });

  it("a budget stop is terminal with the structured budget code", async () => {
    await queue.enqueue({ requestedBy: userId, requestedRole: "admin", turns: [spec("omp", "budgeted",),], },);
    await flush();

    stub.fail(
      "budgeted",
      new HarnessDispatchError(
        "budget_exceeded",
        "budget exceeded (provider): omp is over its provider limit (tokensPerDay)",
      ),
    );

    await queue.idle();

    const row = (await rowsByPrompt()).get("budgeted",);
    expect(row?.status,).toBe("failed",);
    expect(row?.error_code,).toBe("budget_exceeded",);
    expect(row?.result_message_id,).toBeNull();
  });

  it("an unknown throw reads turn_failed", async () => {
    await queue.enqueue({ requestedBy: userId, requestedRole: "admin", turns: [spec("omp", "boom",),], },);
    await flush();

    stub.fail("boom", new Error("adapter exploded",),);
    await queue.idle();

    const row = (await rowsByPrompt()).get("boom",);
    expect(row?.status,).toBe("failed",);
    expect(row?.error_code,).toBe("turn_failed",);
  });
});

describe("priority and deadline admission", () => {
  // Both ordering cases run one in-flight turn at a time, so the claim ORDER
  // is observable on the dispatch stub.
  it("claims a higher-priority turn before an older one", async () => {
    const serial = createHarnessTurnQueue({
      database: fixture.db,
      runtime: () => FAKE_RUNTIME,
      dispatch: stub.dispatch,
      maxConcurrent: 1,
    },);

    await serial.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [{ ...spec("omp", "older",), }, { ...spec("opencode", "urgent",), priority: 3, },],
    },);

    await flush();
    expect(stub.calls.map((call,) => call.prompt),).toEqual(["urgent",],);

    stub.settle("urgent", "msg-urgent",);
    await flush();
    expect(stub.calls.map((call,) => call.prompt),).toEqual(["urgent", "older",],);

    stub.settle("older", "msg-older",);
    await serial.idle();
  });

  it("keeps enqueue order when no turn carries a priority", async () => {
    const serial = createHarnessTurnQueue({
      database: fixture.db,
      runtime: () => FAKE_RUNTIME,
      dispatch: stub.dispatch,
      maxConcurrent: 1,
    },);

    await serial.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [spec("omp", "first",), spec("opencode", "second",),],
    },);

    await flush();
    expect(stub.calls.map((call,) => call.prompt),).toEqual(["first",],);

    stub.settle("first", "msg-first",);
    await flush();
    expect(stub.calls.map((call,) => call.prompt),).toEqual(["first", "second",],);

    stub.settle("second", "msg-second",);
    await serial.idle();
  });

  it("fails an expired turn deadline_expired without dispatching it", async () => {
    await queue.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [{ ...spec("omp", "stale",), deadline: "2020-01-01T00:00:00.000Z", },],
    },);

    await flush();
    await queue.idle();

    expect(stub.calls,).toHaveLength(0,);
    const row = (await rowsByPrompt()).get("stale",);
    expect(row?.status,).toBe("failed",);
    expect(row?.error_code,).toBe("deadline_expired",);
  });

  it("runs a turn whose deadline has not passed", async () => {
    await queue.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [{ ...spec("omp", "fresh",), deadline: "2999-01-01T00:00:00.000Z", },],
    },);

    await flush();
    expect(stub.calls.map((call,) => call.prompt),).toEqual(["fresh",],);

    stub.settle("fresh", "msg-fresh",);
    await queue.idle();
    expect((await rowsByPrompt()).get("fresh",)?.status,).toBe("completed",);
  });
});

describe("cancel", () => {
  it("cancels a queued turn and a running child with no live session", async () => {
    const single = createHarnessTurnQueue({
      database: fixture.db,
      runtime: () => FAKE_RUNTIME,
      dispatch: stub.dispatch,
      maxConcurrent: 1,
    },);

    const batch = await single.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [spec("p1", "head",), spec("p1", "tail",),],
    },);

    await flush();

    // "head" is running on a fake runtime with no registry session (a
    // delegated/factory-created child has no signalable adapter): cancel marks
    // the row cancelled in the queue store and the late completion must not
    // overwrite it. "tail" is still queued and cancels normally.
    const [headId, tailId,] = batch.turnIds;
    await expect(single.cancel("no-such-id",),).resolves.toEqual({
      ok: false,
      code: "unknown_turn",
      reason: `queue turn "no-such-id" is unknown`,
    },);

    await expect(single.cancel(headId!,),).resolves.toEqual({ ok: true, },);

    await expect(single.cancel(tailId!,),).resolves.toEqual({ ok: true, },);
    await expect(single.cancel(tailId!,),).resolves.toEqual({
      ok: false,
      code: "not_cancellable",
      reason: "the turn is already cancelled",
    },);

    stub.settle("head", "msg-head",);
    await single.idle();

    const rows = await rowsByPrompt();
    expect(rows.get("head",)?.status,).toBe("cancelled",);
    expect(rows.get("tail",)?.status,).toBe("cancelled",);
  });

  it("interrupts a running turn through the live harness session", async () => {
    const acp = acpConfig();
    acp.profiles[0]!.name = "p1";
    const { factory, logs, } = fakeFactory({ p1: { models: ["zai/flash",], }, },);
    const runtime = createHarnessRuntime({ acp, factory, },);
    await runtime.registry.ensureProbed("p1",);

    const single = createHarnessTurnQueue({
      database: fixture.db,
      runtime: () => runtime,
      dispatch: stub.dispatch,
      maxConcurrent: 1,
    },);

    const batch = await single.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [spec("p1", "head",),],
    },);

    await flush();

    await expect(single.cancel(batch.turnIds[0]!,),).resolves.toEqual({ ok: true, },);
    expect(logs.get("p1",)?.cancels,).toBe(1,);
    expect((await rowsByPrompt()).get("head",)?.status,).toBe("cancelled",);

    // The real dispatch may still settle after the cancel: its late completion
    // must not overwrite the cancelled row.
    stub.settle("head", "msg-head",);
    await single.idle();
    expect((await rowsByPrompt()).get("head",)?.status,).toBe("cancelled",);
  });
});

describe("interrupt", () => {
  it("interrupts a running turn with no live session and records the verdict", async () => {
    const batch = await queue.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [spec("omp", "head",),],
    },);

    await flush();

    await expect(queue.interrupt(batch.turnIds[0]!, { reason: "operator stop", },),).resolves.toEqual({ ok: true, },);
    const row = await fixture.db.selectFrom("harness_queue_turns",).selectAll()
      .where("id", "=", batch.turnIds[0]!,).executeTakeFirstOrThrow();

    expect(row.status,).toBe("cancelled",);
    expect(row.error_message,).toBe("operator stop",);

    // The dispatch may still settle after the interrupt: its late completion
    // must not overwrite the cancelled row.
    stub.settle("head", "msg-head",);
    await queue.idle();
    expect((await rowsByPrompt()).get("head",)?.status,).toBe("cancelled",);
  });

  it("fans out to the delegated child session", async () => {
    const acp = acpConfig();
    acp.profiles[0]!.name = "p1";
    const { factory, logs, } = fakeFactory({ p1: { models: ["zai/flash",], }, },);
    const runtime = createHarnessRuntime({ acp, factory, },);
    await runtime.registry.ensureProbed("p1",);

    let release: ((outcome: DispatchHarnessTurnOutcome,) => void) | undefined;
    const childDispatch: HarnessQueueDispatch = async (options,) => {
      // The real dispatch creates its adapter through the runtime factory;
      // stand in for that so the queue sees a delegated child.
      await options.runtime.factory("p1", ["fake", "p1",],);
      return new Promise<DispatchHarnessTurnOutcome>((resolve,) => {
        release = resolve;
      },);
    };

    const single = createHarnessTurnQueue({
      database: fixture.db,
      runtime: () => runtime,
      dispatch: childDispatch,
      maxConcurrent: 1,
    },);

    const batch = await single.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [spec("p1", "head",),],
    },);

    await flush();

    await expect(single.interrupt(batch.turnIds[0]!, { reason: "operator stop", },),).resolves.toEqual({ ok: true, },);
    expect(logs.get("p1",)?.cancels,).toBe(1,);
    expect((await rowsByPrompt()).get("head",)?.status,).toBe("cancelled",);

    release?.({ turn: {} as DispatchHarnessTurnOutcome["turn"], messageId: "msg-head", },);
    await single.idle();
  });
});

describe("pump failure", () => {
  it("observes a rejecting pump instead of discarding it, and stays armed", async () => {
    const budget = createSharedAdmissionBudget(1,);
    const failing = createHarnessTurnQueue({
      database: explodingDatabase(fixture.db,),
      runtime: () => FAKE_RUNTIME,
      dispatch: stub.dispatch,
      budget,
    },);

    await withErrorLog(async (errors,) => {
      await failing.enqueue({
        requestedBy: userId,
        requestedRole: "admin",
        turns: [spec("omp", "stuck",),],
      },);

      await failing.idle();
      await flush();

      expect(errors,).toEqual(["harness queue pump failed",],);

      // The rejected claim gave its slot back — a stranded lease would leave
      // the process-wide ceiling permanently unable to admit a turn.
      expect(budget.inUse,).toBe(0,);

      // The queue is not left un-armed: the next trigger pumps again (and its
      // rejection is observed too).
      await failing.enqueue({
        requestedBy: userId,
        requestedRole: "admin",
        turns: [spec("omp", "stuck-again",),],
      },);

      await failing.idle();
      await flush();

      expect(errors,).toEqual(["harness queue pump failed", "harness queue pump failed",],);
    },);
  });
});

describe("recoverAndPump", () => {
  it("fails orphaned running rows interrupted and resumes queued ones", async () => {
    await insertQueuedTurns(fixture.db, [
      {
        id: "t-crash",
        batchId: "b1",
        profile: "p1",
        prompt: "crashed",
        chatId,
        actorId,
        requestedBy: userId,
        requestedRole: "admin",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "t-resume",
        batchId: "b1",
        profile: "p2",
        prompt: "resume",
        chatId,
        actorId,
        requestedBy: userId,
        requestedRole: "admin",
        createdAt: "2026-01-01T00:00:01.000Z",
      },
    ],);

    // Simulate the crash: the row was mid-flight when the process died.
    await fixture.db.updateTable("harness_queue_turns",).set({
      status: "running",
      started_at: "2026-01-01T00:00:00.500Z",
      owner_slug: "instance-a",
    },).where("id", "=", "t-crash",).execute();

    // The NEW process's queue: recovery runs before the first pump.
    const next = createHarnessTurnQueue({
      database: fixture.db,
      runtime: () => FAKE_RUNTIME,
      dispatch: stub.dispatch,
      instanceSlug: "instance-a",
    },);

    const interrupted = await next.recoverAndPump();

    expect(interrupted,).toBe(1,);
    const after = await rowsByPrompt();
    expect(after.get("crashed",)?.status,).toBe("failed",);
    expect(after.get("crashed",)?.error_code,).toBe("interrupted",);
    // The queued survivor was claimed right after recovery.
    expect(stub.calls.map((call,) => call.prompt),).toEqual(["resume",],);

    stub.settle("resume", "msg-resume",);
    await next.idle();
    expect((await rowsByPrompt()).get("resume",)?.status,).toBe("completed",);
  });
});

describe("singleton", () => {
  it("init composes the process queue; reset clears it", () => {
    expect(getHarnessTurnQueue(),).toBeNull();
    initHarnessTurnQueue({ database: fixture.db, runtime: () => FAKE_RUNTIME, dispatch: stub.dispatch, },);
    expect(getHarnessTurnQueue(),).not.toBeNull();
    resetHarnessTurnQueue();
    expect(getHarnessTurnQueue(),).toBeNull();
  });
});

describe("end to end through the real dispatch", () => {
  it("lands the assistant row the dispatch produced", async () => {
    execLog = join(mkdtempSync(join(appTmpRoot("harness",), "harness-queue-",),), "executions.jsonl",);
    setExecLogPath(execLog,);
    initHarnessAdminSettings(acpConfig(),);
    const { factory, } = fakeFactory({ omp: { models: ["zai/flash",], reply: "queued answer", }, },);
    initHarnessRuntime(acpConfig(), factory,);

    // No dispatch override: production is dispatchHarnessTurn itself.
    const real = createHarnessTurnQueue({ database: fixture.db, runtime: getHarnessRuntime, },);
    await real.enqueue({ requestedBy: userId, requestedRole: "solo", turns: [spec("omp", "do the thing",),], },);
    await real.idle();

    const rows = await fixture.db.selectFrom("messages",).selectAll().where("chat_id", "=", chatId,).execute();
    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.role,).toBe("assistant",);
    const queued = [...(await rowsByPrompt()).values(),][0];
    expect(queued?.status,).toBe("completed",);
    expect(queued?.result_message_id,).toBe(rows[0]?.id,);
    expect(existsSync(execLog,),).toBe(true,);
    expect(dirname(dirname(execLog,),),).toBe(appTmpRoot("harness",),);
  });
});

describe("persona at dispatch", () => {
  /** Compose the real dispatch runtime; returns the fake adapters' logs. */
  function setupRuntime(): ReturnType<typeof fakeFactory>["logs"] {
    execLog = join(mkdtempSync(join(appTmpRoot("harness",), "harness-queue-persona-",),), "executions.jsonl",);
    setExecLogPath(execLog,);
    initHarnessAdminSettings(acpConfig(),);
    const { factory, logs, } = fakeFactory({ omp: { models: ["zai/flash",], reply: "queued answer", }, },);
    initHarnessRuntime(acpConfig(), factory,);
    return logs;
  }

  /** Insert one persona owned by `ownerId`. */
  async function insertPersona(id: string, ownerId: string, description: string,): Promise<void> {
    await fixture.db.insertInto("personas",).values({ id, user_id: ownerId, name: "Ada", description, },).execute();
  }

  it("renders the live persona: an edit between enqueue and run is reflected", async () => {
    const logs = setupRuntime();
    const personaId = `persona-live-${tag}`;
    await insertPersona(personaId, userId, "First voice.",);

    // Zero cap parks the turn: the persona edit lands before any claim.
    const parked = createHarnessTurnQueue({ database: fixture.db, runtime: getHarnessRuntime, maxConcurrent: 0, },);
    await parked.enqueue({
      requestedBy: userId,
      requestedRole: "solo",
      turns: [{ ...spec("omp", "do the thing",), personaId, },],
    },);

    await fixture.db.updateTable("personas",).set({ description: "Edited voice.", },).where("id", "=", personaId,)
      .execute();

    const active = createHarnessTurnQueue({ database: fixture.db, runtime: getHarnessRuntime, },);
    await active.recoverAndPump();
    await active.idle();

    const prompts = logs.get("omp",)?.prompts ?? [];
    expect(prompts,).toHaveLength(1,);
    expect(prompts[0],).toContain("[persona voice: Ada]",);
    expect(prompts[0],).toContain("Edited voice.",);
    expect(prompts[0],).not.toContain("First voice.",);
    expect(prompts[0]?.endsWith("do the thing",),).toBe(true,);
  });

  it("fails the turn with turn_failed when the persona is unknown", async () => {
    setupRuntime();
    const active = createHarnessTurnQueue({ database: fixture.db, runtime: getHarnessRuntime, },);
    await active.enqueue({
      requestedBy: userId,
      requestedRole: "solo",
      turns: [{ ...spec("omp", "missing persona",), personaId: "missing-persona", },],
    },);

    await active.idle();

    expect((await rowsByPrompt()).get("missing persona",),).toMatchObject({
      status: "failed",
      error_code: "turn_failed",
      result_message_id: null,
    },);
  });

  it("fails the turn with turn_failed when the persona belongs to another user", async () => {
    setupRuntime();
    const otherUserId = `user-other-persona-${tag}`;
    await fixture.db.insertInto("users",).values({
      id: otherUserId,
      username: `other-persona-${tag}`,
      display_name: "Other",
      role: "solo",
      status: "active",
      settings: "{}",
    },).execute();

    const personaId = `persona-foreign-${tag}`;
    await insertPersona(personaId, otherUserId, "Not yours.",);

    const active = createHarnessTurnQueue({ database: fixture.db, runtime: getHarnessRuntime, },);
    await active.enqueue({
      requestedBy: userId,
      requestedRole: "solo",
      turns: [{ ...spec("omp", "foreign persona",), personaId, },],
    },);

    await active.idle();

    expect((await rowsByPrompt()).get("foreign persona",),).toMatchObject({
      status: "failed",
      error_code: "turn_failed",
      result_message_id: null,
    },);
  });
});

describe("authorization at admission", () => {
  /**
   * Real dispatch throughout this block: only the production gate can prove
   * what role a turn ran under. Seeds admin settings, a temp exec log and a
   * composed runtime; queues run production dispatch by default.
   */
  function setupAuthRuntime(): void {
    execLog = join(mkdtempSync(join(appTmpRoot("harness",), "harness-queue-auth-",),), "executions.jsonl",);
    setExecLogPath(execLog,);
    initHarnessAdminSettings(acpConfig(),);
    const { factory, } = fakeFactory({ omp: { models: ["zai/flash",], reply: "queued answer", }, },);
    initHarnessRuntime(acpConfig(), factory,);
  }

  it("refuses a queued turn when the caller is demoted before the pump", async () => {
    // A zero-cap queue enqueues without claiming: the demotion lands before
    // any pump resolves the role, so no timing race is involved.
    setupAuthRuntime();
    const parked = createHarnessTurnQueue({
      database: fixture.db,
      runtime: getHarnessRuntime,
      maxConcurrent: 0,
    },);

    await parked.enqueue({
      requestedBy: userId,
      requestedRole: "solo",
      turns: [spec("omp", "stale-role",),],
    },);

    await fixture.db.updateTable("users",).set({ role: "user", },).where("id", "=", userId,).execute();

    const active = createHarnessTurnQueue({
      database: fixture.db,
      runtime: getHarnessRuntime,
    },);

    await active.recoverAndPump();
    await active.idle();

    // The enqueue-time snapshot reached dispatch but authorized nothing: the
    // gate judged the live (demoted) role and the row records why.
    expect((await rowsByPrompt()).get("stale-role",),).toMatchObject({
      status: "failed",
      error_code: "role_denied",
      result_message_id: null,
    },);

    const staleMessages = await fixture.db.selectFrom("messages",).selectAll().where("chat_id", "=", chatId,).execute();
    expect(staleMessages,).toHaveLength(0,);
  });

  it("runs a demotion inside the claim-to-admission window at the new role", async () => {
    // Demote exactly where the old queue-side check used to sit: after the
    // claim, before admission. The gate must still fail the turn closed.
    setupAuthRuntime();
    const demoteThenDispatch: HarnessQueueDispatch = async (options,) => {
      await fixture.db.updateTable("users",).set({ role: "user", },).where("id", "=", userId,).execute();
      const runtime = getHarnessRuntime();
      if (!runtime) { throw new Error("auth test runtime not composed",); }
      return dispatchHarnessTurn({ ...options, runtime, },);
    };

    const active = createHarnessTurnQueue({
      database: fixture.db,
      runtime: getHarnessRuntime,
      dispatch: demoteThenDispatch,
    },);

    await active.enqueue({
      requestedBy: userId,
      requestedRole: "solo",
      turns: [spec("omp", "window-demotion",),],
    },);

    await active.idle();

    expect((await rowsByPrompt()).get("window-demotion",),).toMatchObject({
      status: "failed",
      error_code: "role_denied",
      result_message_id: null,
    },);

    const messages = await fixture.db.selectFrom("messages",).selectAll().where("chat_id", "=", chatId,).execute();
    expect(messages,).toHaveLength(0,);
  });

  it("keeps pumping other callers after refusing a demoted turn", async () => {
    const healthyId = `user-harness-queue-${tag}-healthy`;
    await fixture.db.insertInto("users",).values({
      id: healthyId,
      username: `harness-queue-${tag}-healthy`,
      display_name: "Harness Queue Healthy",
      role: "solo",
      status: "active",
      settings: "{}",
    },).execute();

    // Both rows are queued before any queue pumps; only the first caller is
    // demoted, so the second turn must still run.
    await insertQueuedTurns(fixture.db, [
      {
        id: "t-stale",
        batchId: "b-auth",
        profile: "omp",
        prompt: "stale",
        chatId,
        actorId,
        requestedBy: userId,
        requestedRole: "solo",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "t-live",
        batchId: "b-auth",
        profile: "omp",
        prompt: "live",
        chatId,
        actorId,
        requestedBy: healthyId,
        requestedRole: "solo",
        createdAt: "2026-01-01T00:00:01.000Z",
      },
    ],);

    setupAuthRuntime();

    await fixture.db.updateTable("users",).set({ role: "user", },).where("id", "=", userId,).execute();

    const active = createHarnessTurnQueue({
      database: fixture.db,
      runtime: getHarnessRuntime,
    },);

    await active.recoverAndPump();
    await active.idle();

    const rows = await rowsByPrompt();
    expect(rows.get("stale",),).toMatchObject({ status: "failed", error_code: "role_denied", },);
    expect(rows.get("live",),).toMatchObject({ status: "completed", },);
    expect(rows.get("live",)?.result_message_id,).not.toBeNull();
  });
});

describe("worktree ref round-trip", () => {
  it("persists the ref and re-resolves it with a server principal at dispatch", async () => {
    const repoRoot = mkdtempSync(join(appTmpRoot("harness",), "queue-wt-",),);
    const root = join(repoRoot, "tree", "wt-queue",);
    mkdirSync(root, { recursive: true, },);
    setTurnWorktreeListerForTests(() =>
      [
        `worktree ${repoRoot}`,
        "HEAD abc",
        "branch refs/heads/main-checkout",
        "",
        `worktree ${root}`,
        "HEAD abc",
        "branch refs/heads/wt-queue",
        "",
      ].join("\n",), repoRoot,);

    listerRoots.push(repoRoot,);

    try {
      const localQueue = createHarnessTurnQueue({
        database: fixture.db,
        runtime: () => FAKE_RUNTIME,
        dispatch: stub.dispatch,
        repoRoot,
      },);

      const { turnIds, } = await localQueue.enqueue({
        requestedBy: userId,
        requestedRole: "admin",
        turns: [{ ...spec("omp", "wt-prompt",), worktreeRef: "wt-queue", },],
      },);

      expect(turnIds,).toHaveLength(1,);
      // The re-resolve adds one realpath hop before the dispatch seam.
      await stub.waitForCall();

      expect(stub.calls,).toHaveLength(1,);
      expect(stub.calls[0]?.worktreeRef,).toBe("wt-queue",);
      expect(stub.calls[0]?.worktreeRoot,).toBe(root,);
      const row = await fixture.db
        .selectFrom("harness_queue_turns",)
        .select("worktree_ref",)
        .where("id", "=", turnIds[0]!,)
        .executeTakeFirst();

      expect(row?.worktree_ref,).toBe("wt-queue",);

      stub.settle("wt-prompt", "m-wt",);
      await localQueue.idle();
    } finally {
      rmSync(repoRoot, { recursive: true, force: true, },);
    }
  });
});

describe("reprioritise", () => {
  it("reads unknown_turn for a missing id", async () => {
    const result = await queue.reprioritise("no-such-turn", 5,);

    expect(result,).toEqual({
      ok: false,
      code: "unknown_turn",
      reason: 'queue turn "no-such-turn" is unknown',
    },);
  });

  it("moves a queued turn and persists the new priority", async () => {
    // Three turns on one profile: the pump claims at most 2, so one stays queued.
    const batch = await queue.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [spec("omp", "p1",), spec("omp", "p2",), spec("omp", "p3",),],
    },);

    await flush();

    const result = await queue.reprioritise(batch.turnIds[2]!, 9,);
    expect(result,).toEqual({ ok: true, },);
    const row = await fixture.db
      .selectFrom("harness_queue_turns",)
      .select("priority",)
      .where("id", "=", batch.turnIds[2]!,)
      .executeTakeFirst();

    expect(row?.priority,).toBe(9,);

    // One profile: the pump claims exactly one turn at a time, so settle
    // serially, letting each completion release the profile for the next.
    // The bump made p3 highest priority, so the NEXT claim is p3 — the
    // reprioritise is observable in the claim order itself.
    stub.settle("p1", "m1",);
    await flush();
    expect(stub.calls.at(-1,)?.prompt,).toBe("p3",);
    stub.settle("p3", "m3",);
    await flush();
    stub.settle("p2", "m2",);
    await queue.idle();
  });

  it("refuses a claimed turn with not_queued", async () => {
    const batch = await queue.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [spec("omp", "claimed",),],
    },);

    await flush();
    expect((await rowsByPrompt()).get("claimed",)?.status,).toBe("running",);

    const result = await queue.reprioritise(batch.turnIds[0]!, 9,);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.code,).toBe("not_queued",); }

    stub.settle("claimed", "m1",);
    await queue.idle();
  });

  it("refuses a terminal turn with not_queued", async () => {
    const batch = await queue.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [spec("omp", "done",),],
    },);

    await flush();
    stub.settle("done", "m-done",);
    await queue.idle();

    const result = await queue.reprioritise(batch.turnIds[0]!, 9,);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.code,).toBe("not_queued",); }
  });
});

describe("global generation pause", () => {
  it("enqueue refuses while paused", async () => {
    await setConfig(fixture.db, GENERATION_PAUSED_KEY, "true", "test pause",);

    await expect(queue.enqueue({
      requestedBy: userId,
      requestedRole: "admin",
      turns: [spec("omp", "paused-enqueue",),],
    },),).rejects.toMatchObject({ name: "HarnessQueueError", code: "generation_paused", },);
  });

  it("holds queued turns while paused, claims them after unpause, and still cancels", async () => {
    let paused = true;
    const heldQueue = createHarnessTurnQueue({
      database: fixture.db,
      runtime: () => FAKE_RUNTIME,
      dispatch: stub.dispatch,
      isPaused: async () => paused,
    },);

    const queuedTurn = (id: string, prompt: string,) => ({
      id,
      batchId: `batch-${id}`,
      profile: "omp",
      prompt,
      chatId,
      actorId,
      requestedBy: userId,
      requestedRole: "admin",
      priority: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await insertQueuedTurns(fixture.db, [
      queuedTurn("paused-turn-1", "held-by-pause",),
      queuedTurn("paused-turn-2", "cancelled-while-paused",),
    ],);

    await heldQueue.recoverAndPump();
    await flush();
    expect(stub.calls.length,).toBe(0,);
    expect((await rowsByPrompt()).get("held-by-pause",)?.status,).toBe("queued",);

    const cancelled = await heldQueue.cancel("paused-turn-2",);
    expect(cancelled.ok,).toBe(true,);

    paused = false;
    await heldQueue.recoverAndPump();
    await stub.waitForCall();
    expect(stub.calls.map((call,) => call.prompt),).toEqual(["held-by-pause",],);
    stub.settle("held-by-pause", "paused-message",);
    await heldQueue.idle();
  });
});

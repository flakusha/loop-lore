// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * E2E: harness queue control surface (priority edit, live interrupt, status
 * filter) over the full HTTP -> Elysia stack with the REAL dispatch path and
 * a controllable in-process ACP adapter (no subprocess, no ports):
 *   - reprioritising a queued turn via HTTP reorders the fake adapter's
 *     prompt calls (priority desc claim order, persisted in SQLite);
 *   - a live running turn is refused by `cancel` when owned elsewhere but
 *     interrupted (with reason and bodyless, like the TUI) with the adapter
 *     `cancel()` signalled and the row cancelled with the reason;
 *   - `?status=` filters before `limit`, and an unknown status is a 422.
 * Deterministic: held prompts gate on explicit release, never sleeps; the
 * only polling is the bounded HTTP/DB wait helpers (each iteration awaits a
 * fresh HTTP read, so the wait tracks the condition, not the clock).
 */

import { type HarnessAcpConfig, } from "@/config/schema/harness";
import { ActorType, AgentType, ChatMode, ChatType, HarnessQueueTurnStatus, } from "@/db/enums";
import { resetExecLogPath, setExecLogPath, } from "@/harness/exec-log";
import {
  type HarnessAcpAdapter,
  type HarnessAdapterFactory,
  type HarnessTurnResult,
  PermissionDecisionRefusedError,
} from "@/integrations/harness/adapter-types";
import { initHarnessAdminSettings, resetHarnessAdminSettings, } from "@/integrations/harness/admin-settings";
import { answerCarriesDecision, wirePermissionOutcome, } from "@/integrations/harness/permission-outcome";
import { initHarnessTurnQueue, resetHarnessTurnQueue, } from "@/integrations/harness/queue";
import { insertQueuedTurns, } from "@/integrations/harness/queue-store";
import {
  getHarnessRuntime,
  initHarnessRuntime,
  resetHarnessRuntime,
} from "@/integrations/harness/runtime";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { mkdtempSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { type ApiClient, createClient, } from "../helpers/client";
import { SEED, seedUsers, } from "../helpers/seed";
import { createTestServer, type TestServer, } from "../helpers/server";

const QUEUE = "/api/v1/harness/queue";
/** Chat + assistant actor the queue turns land in (real FK targets). */
const CHAT_ID = "a0000015-0000-4000-a000-000000000001";
const ACTOR_ID = "a0000015-0000-4000-a000-000000000002";

/** The ACP config the admin store and the runtime are seeded with. */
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

/**
 * A controllable adapter factory: every prompt() call is recorded in arrival
 * order and parks on a gate the test releases by prompt text. cancel() counts
 * but deliberately does NOT release the gate — an interrupt must observe the
 * row verdict without racing the dispatch continuation.
 */
function controlledFactory(): {
  factory: HarnessAdapterFactory;
  prompts: string[];
  /** Release the Nth prompt call (arrival order = claim order under cap 1). */
  release: (index: number,) => void;
  cancelCount: () => number;
} {
  const prompts: string[] = [];
  const gates: Array<(value: HarnessTurnResult,) => void> = [];
  let cancels = 0;
  const result: HarnessTurnResult = {
    text: "controlled ok",
    stopReason: "end_turn",
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, },
    costUsd: null,
    acpSessionId: "controlled-session",
    transcript: { text: "controlled ok", thinking: [], modes: [], toolCalls: [], toolResults: [], },
  };

  const adapter: HarnessAcpAdapter = {
    enumerateModels: () => Promise.resolve(["zai/flash",],),
    setModel: () => Promise.resolve(),
    setEffort: () => Promise.resolve(),
    prompt: (prompt: string,) => {
      prompts.push(prompt,);
      const gate = Promise.withResolvers<HarnessTurnResult>();
      gates.push(gate.resolve,);
      return gate.promise;
    },
    cancel: () => {
      cancels += 1;
      return Promise.resolve();
    },
    fetchUsageReports: () => Promise.resolve(null,),
    quotaSurface: "none",
    pendingPermission: () => null,
    respondPermission: (outcome,) => {
      const answer = wirePermissionOutcome(outcome, [],);
      if (!answerCarriesDecision(answer, outcome, [],)) {
        throw new PermissionDecisionRefusedError(answer,);
      }

      return answer;
    },
    close: () => {},
    setMode: () => Promise.resolve({},),
    listSessions: () => Promise.resolve([],),
    resumeSession: () => Promise.resolve(),
    loadSession: () => Promise.resolve({ text: "", thinking: [], modes: [], toolCalls: [], toolResults: [], },),
  };

  const factory: HarnessAdapterFactory = (profile,) => {
    if (profile !== "omp") {
      return Promise.reject(new Error(`no controlled adapter for ${profile}`,),);
    }

    return adapter;
  };

  return { factory, prompts, release: (index,) => gates[index]?.(result,), cancelCount: () => cancels, };
}

/** Poll the batch listing until one turn reaches the wanted status (bounded ~6s). */
async function waitForStatus(
  api: ApiClient,
  batchId: string,
  turnId: string,
  wanted: string,
): Promise<void> {
  let last: { items?: Array<{ id: string; status: string }> } | undefined;
  for (let attempt = 0; attempt < 60; attempt++) {
    const res = await api.get<{ items: Array<{ id: string; status: string }> }>(
      `${QUEUE}?batchId=${batchId}`,
    );

    last = res.data ?? undefined;
    expect(res.ok,).toBe(true,);
    const row = res.data!.items.find((item,) => item.id === turnId);
    if (row?.status === wanted) { return; }
    await Bun.sleep(50,);
  }

  throw new Error(
    `queue turn ${turnId} never reached ${wanted}: ${JSON.stringify(last?.items,)}`,
  );
}

/** Read one queue row straight from SQLite. */
async function row(
  db: TestServer["db"],
  turnId: string,
): Promise<{ status: string; error_message: string | null }> {
  const fetched = await db
    .selectFrom("harness_queue_turns",)
    .select(["status", "error_message",],)
    .where("id", "=", turnId,)
    .executeTakeFirst();

  expect(fetched,).toBeDefined();
  return fetched!;
}

/** Compose the full admin settings + runtime + queue singleton stack. */
function composeStack(factory: HarnessAdapterFactory, db: TestServer["db"],): void {
  initHarnessAdminSettings(acpConfig(),);
  initHarnessRuntime(acpConfig(), factory,);
  // maxConcurrent 1 is the whole-queue in-flight cap (the per-profile slot
  // is the inFlight map itself); one held turn keeps the rest queued.
  initHarnessTurnQueue({ database: db, runtime: getHarnessRuntime, maxConcurrent: 1, },);
}

/** Reset every harness singleton this file composes. */
function resetStack(): void {
  resetHarnessTurnQueue();
  resetHarnessRuntime();
  resetHarnessAdminSettings();
}

/** Enqueue one batch and return { batchId, turnIds }. */
async function enqueue(
  api: ApiClient,
  turns: Array<{ prompt: string; priority?: number }>,
): Promise<{ batchId: string; turnIds: string[] }> {
  const res = await api.post<{ batchId: string; turnIds: string[] }>(QUEUE, {
    turns: turns.map((turn,) => ({
      profile: "omp",
      prompt: turn.prompt,
      chatId: CHAT_ID,
      actorId: ACTOR_ID,
      ...(turn.priority === undefined ? {} : { priority: turn.priority, }),
    })),
  },);

  expect(res.ok,).toBe(true,);
  return res.data!;
}

describe("Harness queue control E2E", () => {
  let server: TestServer;
  let admin: ApiClient;
  let user: ApiClient;

  beforeAll(async () => {
    server = await createTestServer({ auth: { required: true, }, },);
    await seedUsers(server.db,);
    admin = createClient(server.url,);
    user = createClient(server.url,);
    await admin.loginAs(SEED.admin.username, SEED.admin.password,);
    await user.loginAs(SEED.user.username, SEED.user.password,);
    await server.db.insertInto("chats",).values({
      id: CHAT_ID,
      name: "Harness Queue Control E2E",
      type: ChatType.Direct,
      mode: ChatMode.Story,
      created_by: SEED.admin.id,
    },).execute();

    await server.db.insertInto("actors",).values({
      id: ACTOR_ID,
      actor_type: ActorType.Character,
      display_name: "Queue Control E2E Assistant",
      owner_id: SEED.admin.id,
      agent_type: AgentType.Ai,
      settings: "{}",
      import_spec: "raw",
    },).execute();

    // The dispatch path writes an exec-log line; park it in a temp dir.
    setExecLogPath(join(mkdtempSync(join(tmpdir(), "harness-queue-control-e2e-",),), "executions.jsonl",),);
  },);

  afterAll(async () => {
    resetStack();
    resetExecLogPath();
    await server.close();
  },);

  test("priority edit reorders claims over HTTP + SQLite", async () => {
    const ctl = controlledFactory();
    composeStack(ctl.factory, server.db,);
    try {
      const { batchId, turnIds, } = await enqueue(admin, [
        { prompt: "ctrl turn one", priority: 10, },
        { prompt: "ctrl turn two", priority: 1, },
        { prompt: "ctrl turn three", priority: 1, },
      ],);

      // Turn 1 claims first (highest priority) and holds the only slot.
      await waitForStatus(admin, batchId, turnIds[0]!, "running",);

      const edited = await admin.post(`${QUEUE}/turns/${turnIds[2]!}/priority`, { priority: 50, },);
      expect(edited.status,).toBe(200,);
      expect(await edited.data,).toMatchObject({ ok: true, },);

      ctl.release(0,);

      // Turn 3 (priority 50) claims the freed slot BEFORE turn 2 (priority
      // 1), despite being enqueued last with the lower initial priority.
      await waitForStatus(admin, batchId, turnIds[2]!, "running",);
      ctl.release(1,);
      await waitForStatus(admin, batchId, turnIds[1]!, "running",);
      ctl.release(2,);
      await waitForStatus(admin, batchId, turnIds[1]!, "completed",);
      await waitForStatus(admin, batchId, turnIds[2]!, "completed",);

      // The adapter saw the same order (the dispatch path may wrap the
      // prompt, so match by marker substring).
      const third = ctl.prompts.findIndex((p,) => p.includes("ctrl turn three",));
      const second = ctl.prompts.findIndex((p,) => p.includes("ctrl turn two",));
      expect(third,).toBe(1,);
      expect(second,).toBe(2,);
    } finally {
      resetStack();
    }
  });

  test("priority edge cases: 422 non-integer, 404 unknown, 409 non-queued, 403 non-admin", async () => {
    const ctl = controlledFactory();
    composeStack(ctl.factory, server.db,);
    try {
      const notInteger = await admin.post(`${QUEUE}/turns/no-such/priority`, { priority: 1.5, },);
      expect(notInteger.status,).toBe(422,);

      const missing = await admin.post(`${QUEUE}/turns/no-such/priority`, { priority: 5, },);
      expect(missing.status,).toBe(404,);

      // A running turn is past the claim gate: refused with 409.
      const running = await enqueue(admin, [{ prompt: "ctrl edge running", },],);
      await waitForStatus(admin, running.batchId, running.turnIds[0]!, "running",);
      const busy = await admin.post(
        `${QUEUE}/turns/${running.turnIds[0]!}/priority`,
        { priority: 99, },
      );

      expect(busy.status,).toBe(409,);

      // A finished turn is likewise refused.
      ctl.release(0,);
      await waitForStatus(admin, running.batchId, running.turnIds[0]!, "completed",);
      const done = await admin.post(
        `${QUEUE}/turns/${running.turnIds[0]!}/priority`,
        { priority: 99, },
      );

      expect(done.status,).toBe(409,);

      const denied = await user.post(`${QUEUE}/turns/no-such/priority`, { priority: 5, },);
      expect(denied.status,).toBe(403,);
    } finally {
      resetStack();
    }
  });

  test("priority and interrupt read 503 while the queue is not composed", async () => {
    resetHarnessTurnQueue();

    const priority = await admin.post(`${QUEUE}/turns/no-such/priority`, { priority: 5, },);
    expect(priority.status,).toBe(503,);

    const interrupt = await admin.post(`${QUEUE}/turns/no-such/interrupt`,);
    expect(interrupt.status,).toBe(503,);
  });

  test("live and foreign running turns: cancel refuses, interrupt stops with and without a reason", async () => {
    try {
      // A running turn owned by ANOTHER instance: cancel refuses (409) but
      // interrupt is the delegated-child hard stop and still records.
      // Seed BEFORE composing: the boot pump is detached, so composing first
      // could claim the row between insert and the running update.
      const foreign = "ctrl-foreign-running";
      await insertQueuedTurns(server.db, [{
        id: foreign,
        batchId: "ctrl-foreign-batch",
        profile: "omp",
        prompt: "ctrl foreign",
        chatId: CHAT_ID,
        actorId: ACTOR_ID,
        requestedBy: SEED.admin.id,
        requestedRole: "admin",
        createdAt: "2026-01-01T00:00:00.000Z",
      },],);

      await server.db
        .updateTable("harness_queue_turns",)
        .set({
          status: HarnessQueueTurnStatus.Running,
          started_at: "2026-01-01T00:00:01.000Z",
          owner_slug: "other-instance",
        },)
        .where("id", "=", foreign,)
        .execute();

      const ctl = controlledFactory();
      composeStack(ctl.factory, server.db,);

      const refused = await admin.post(`${QUEUE}/turns/${foreign}/cancel`,);
      expect(refused.status,).toBe(409,);

      const stopped = await admin.post(`${QUEUE}/turns/${foreign}/interrupt`, {
        reason: "operator stop",
      },);

      expect(stopped.status,).toBe(200,);
      expect(await stopped.data,).toMatchObject({ ok: true, },);
      const foreignRow = await row(server.db, foreign,);
      expect(foreignRow.status,).toBe("cancelled",);
      expect(foreignRow.error_message,).toContain("operator stop",);

      // A LIVE running turn on this instance: interrupt with a reason
      // signals the adapter and records the cancelled verdict.
      const held = await enqueue(admin, [{ prompt: "ctrl held one", },],);
      await waitForStatus(admin, held.batchId, held.turnIds[0]!, "running",);
      const before = ctl.cancelCount();
      const interrupted = await admin.post(`${QUEUE}/turns/${held.turnIds[0]!}/interrupt`, {
        reason: "operator stop",
      },);

      expect(interrupted.status,).toBe(200,);
      expect(await interrupted.data,).toMatchObject({ ok: true, },);
      expect(ctl.cancelCount(),).toBeGreaterThan(before,);
      const heldRow = await row(server.db, held.turnIds[0]!,);
      expect(heldRow.status,).toBe("cancelled",);
      expect(heldRow.error_message,).toContain("operator stop",);
      // Settle the parked dispatch; the cancelled verdict already won, so the
      // run loop must not overwrite it.
      ctl.release(0,);

      // Already cancelled: refused with 409. Unknown id: 404. Non-admin: 403.
      const again = await admin.post(`${QUEUE}/turns/${held.turnIds[0]!}/interrupt`,);
      expect(again.status,).toBe(409,);
      const missing = await admin.post(`${QUEUE}/turns/no-such/interrupt`,);
      expect(missing.status,).toBe(404,);
      const denied = await user.post(`${QUEUE}/turns/${foreign}/interrupt`,);
      expect(denied.status,).toBe(403,);

      // A SECOND live turn interrupted bodyless (the TUI interruptQueueTurn
      // shape): 200, adapter cancel signalled, row cancelled.
      const held2 = await enqueue(admin, [{ prompt: "ctrl held two", },],);
      await waitForStatus(admin, held2.batchId, held2.turnIds[0]!, "running",);
      const before2 = ctl.cancelCount();
      const bodyless = await admin.post(`${QUEUE}/turns/${held2.turnIds[0]!}/interrupt`,);
      expect(bodyless.status,).toBe(200,);
      expect(await bodyless.data,).toMatchObject({ ok: true, },);
      expect(ctl.cancelCount(),).toBeGreaterThan(before2,);
      const held2Row = await row(server.db, held2.turnIds[0]!,);
      expect(held2Row.status,).toBe("cancelled",);
      ctl.release(1,);
    } finally {
      resetStack();
    }
  });

  test("?status= filters before limit, rejects an unknown status, denies non-admins", async () => {
    const ctl = controlledFactory();
    composeStack(ctl.factory, server.db,);
    try {
      // Seed one batch with distinct terminal states; composing happened
      // first, so the direct inserts never reach a pump.
      const batchId = "ctrl-filter-batch";
      const queuedId = "ctrl-filter-queued";
      const doneId = "ctrl-filter-completed";
      const cancelledOld = "ctrl-filter-cancelled-old";
      const cancelledNew = "ctrl-filter-cancelled-new";
      const seeds = [
        { id: cancelledOld, createdAt: "2026-01-01T00:00:01.000Z", },
        { id: cancelledNew, createdAt: "2026-01-01T00:00:02.000Z", },
        { id: doneId, createdAt: "2026-01-01T00:00:03.000Z", },
        { id: queuedId, createdAt: "2026-01-01T00:00:04.000Z", },
      ];

      await insertQueuedTurns(
        server.db,
        seeds.map((seed,) => ({
          id: seed.id,
          batchId,
          profile: "omp",
          prompt: `ctrl filter ${seed.id}`,
          chatId: CHAT_ID,
          actorId: ACTOR_ID,
          requestedBy: SEED.admin.id,
          requestedRole: "admin",
          createdAt: seed.createdAt,
        })),
      );

      await server.db.updateTable("harness_queue_turns",)
        .set({ status: HarnessQueueTurnStatus.Cancelled, finished_at: "2026-01-01T00:01:00.000Z", },)
        .where("id", "in", [cancelledOld, cancelledNew,],)
        .execute();

      await server.db.updateTable("harness_queue_turns",)
        .set({
          status: HarnessQueueTurnStatus.Completed,
          started_at: "2026-01-01T00:00:30.000Z",
          finished_at: "2026-01-01T00:00:31.000Z",
        },)
        .where("id", "=", doneId,)
        .execute();

      const idsFor = async (status: string, limit?: number,) => {
        const res = await admin.get<{ items: Array<{ id: string; status: string }> }>(
          `${QUEUE}?batchId=${batchId}&status=${status}${limit === undefined ? "" : `&limit=${limit}`}`,
        );

        expect(res.ok,).toBe(true,);
        return res.data!.items;
      };

      expect((await idsFor("queued",)).map((item,) => item.id),).toEqual([queuedId,],);
      expect((await idsFor("completed",)).map((item,) => item.id),).toEqual([doneId,],);
      // Status filter applies BEFORE limit: one cancelled row even though a
      // newer completed row exists.
      const limited = await idsFor("cancelled", 1,);
      expect(limited.map((item,) => item.id),).toEqual([cancelledNew,],);

      const bogus = await admin.get(`${QUEUE}?batchId=${batchId}&status=bogus`,);
      expect(bogus.status,).toBe(422,);

      const denied = await user.get(`${QUEUE}?batchId=${batchId}&status=queued`,);
      expect(denied.status,).toBe(403,);
    } finally {
      resetStack();
    }
  });
});

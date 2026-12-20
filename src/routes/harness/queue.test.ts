// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route tests for the harness turn queue surface
 * (TASK-harness-multi-agent-turn-queue): the admin guard denies non-admins,
 * an uncomposed queue reads 503 (the surface is inert when the integration
 * is disabled), and enqueue/list/cancel round-trip the queue service.
 *
 * Resource contract (parallel-safe): ONE in-memory migrated DB per test
 * (fixed fixture ids are per-DB, so cross-test uniqueness holds), a stub
 * dispatch seam whose turns the test settles by hand (no sleeps), and the
 * process-shared queue singleton reset around EVERY test in
 * beforeEach/afterEach (resetHarnessTurnQueue). Each test settles every turn
 * it enqueues, so no gates leak into sibling tests.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { Elysia, } from "elysia";
import { HarnessQueueTurnStatus, } from "../../db/enums";
import { type HarnessQueueOccupancy, } from "../../frontend/alpine/admin-harness-schema";
import { initHarnessAdminSettings, resetHarnessAdminSettings, } from "../../integrations/harness/admin-settings";
import { type DispatchHarnessTurnOptions, type DispatchHarnessTurnOutcome, } from "../../integrations/harness/dispatch";
import {
  getHarnessTurnQueue,
  type HarnessQueueDispatch,
  initHarnessTurnQueue,
  resetHarnessTurnQueue,
} from "../../integrations/harness/queue";
import { insertQueuedTurns, } from "../../integrations/harness/queue-store";
import { type HarnessRuntime, } from "../../integrations/harness/runtime";
import {
  createSharedAdmissionBudget,
  type SharedAdmissionBudget,
} from "../../integrations/harness/shared-admission-budget";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, } from "../../test-utils/insert-helpers";
import { NOT_COMPOSED, QUEUE_NOT_COMPOSED, } from "./not-composed";
import { harnessQueueRoutes, } from "./queue";

import { existsSync, mkdirSync, mkdtempSync, rmSync, } from "node:fs";
import { basename, join, } from "node:path";
import { setTurnWorktreeListerForTests, } from "../../integrations/harness/repo-access/principal-scope";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Route tests for the harness turn queue surface
 * an uncomposed queue reads 503 (the surface is inert when the integration
 * is disabled), and enqueue/list/cancel round-trip the queue service.
 *
 * Resource contract (parallel-safe): ONE in-memory migrated DB per test
 * (fixed fixture ids are per-DB, so cross-test uniqueness holds), a stub
 * dispatch seam whose turns the test settles by hand (no sleeps), and the
 * process-shared queue singleton reset around EVERY test in
 * beforeEach/afterEach (resetHarnessTurnQueue). Each test settles every turn
 * it enqueues, so no gates leak into sibling tests.
 */

/** The runtime is only an enqueue-time gate here; the stub never reads it. */
const FAKE_RUNTIME = {} as HarnessRuntime;

/** Fixed fixture ids — one set of FK rows per test DB. */
const USER_ID = "user-queue-routes";
const ACTOR_ID = "actor-queue-routes";
const CHAT_ID = "chat-queue-routes";

let fixture: TestDb;

/** A dispatch stub whose in-flight turns the test settles by hand. */
function stubDispatch(): {
  dispatch: HarnessQueueDispatch;
  calls: DispatchHarnessTurnOptions[];
  settle: (prompt: string, messageId: string,) => void;
  waitForCall: () => Promise<void>;
} {
  const calls: DispatchHarnessTurnOptions[] = [];
  const gates = new Map<string, (verdict: Promise<DispatchHarnessTurnOutcome>,) => void>();
  const waiters: Array<() => void> = [];
  const dispatch: HarnessQueueDispatch = (options,) => {
    calls.push(options,);
    for (const notify of waiters.splice(0, waiters.length,)) { notify(); }
    return new Promise<DispatchHarnessTurnOutcome>((resolve, reject,) => {
      gates.set(options.prompt, (verdict,) => verdict.then(resolve, reject,),);
    },);
  };

  return {
    dispatch,
    calls,
    settle(prompt, messageId,) {
      gates.get(prompt,)!(Promise.resolve({ turn: {} as DispatchHarnessTurnOutcome["turn"], messageId, },),);
    },
    async waitForCall() {
      if (calls.length > 0) { return; }
      await new Promise<void>((resolve,) => {
        waiters.push(resolve,);
      },);
    },
  };
}

/** Compose the queue SINGLETON over the fixture with a stubbed dispatch. */
function composeQueue(dispatch: HarnessQueueDispatch, maxConcurrent?: number, budget?: SharedAdmissionBudget,): void {
  resetHarnessTurnQueue();
  initHarnessTurnQueue({
    database: fixture.db,
    runtime: () => FAKE_RUNTIME,
    dispatch,
    ...(maxConcurrent === undefined ? {} : { maxConcurrent, }),
    ...(budget === undefined ? {} : { budget, }),
  },);
}

/** Mount the routes on a fresh app with a fixed principal. */
function app(role: string | null,) {
  return new Elysia()
    .derive(() => ({ userId: USER_ID, userRole: role, }))
    .use(harnessQueueRoutes(),);
}

/** Hit a path on a fresh mounted app. */
function hit(role: string | null, method: string, path: string, body?: unknown,): Promise<Response> {
  return app(role,).handle(
    new Request(`http://localhost${path}`, {
      method,
      ...(body === undefined ? {} : {
        headers: { "content-type": "application/json", },
        body: JSON.stringify(body,),
      }),
    },),
  );
}

/** A one-turn enqueue body against the fixture chat. */
function bodyWith(
  prompt: string,
  priority?: number,
): { turns: { profile: string; prompt: string; chatId: string; actorId: string; priority?: number }[] } {
  return {
    turns: [{
      profile: "omp",
      prompt,
      chatId: CHAT_ID,
      actorId: ACTOR_ID,
      ...(priority === undefined ? {} : { priority, }),
    },],
  };
}

/** One macro-task turn: flushes the claim chain (microtasks) exactly once. */
async function flush(): Promise<void> {
  await new Promise<void>((resolve,) => setImmediate(resolve,));
}

beforeEach(async () => {
  fixture = await createTestDb();
  initHarnessAdminSettings({
    enabled: true,
    profiles: [{
      name: "omp",
      command: ["fake",],
      tiers: {
        good: { model: "zai/glm", capabilities: ["tools", "thinking",], },
        fast: { model: "zai/flash", capabilities: ["tools",], },
      },
      tosGrayzoneAcknowledged: true,
    },],
  },);

  await fixture.db.insertInto("users",).values({
    id: USER_ID,
    username: "queue-routes",
    display_name: "Queue Routes",
    role: "solo",
    status: "active",
    settings: "{}",
  },).execute();

  await insertActors(fixture.db, "Alice", {
    id: ACTOR_ID,
    actor_type: "character",
    owner_id: USER_ID,
    agent_type: "ai",
    settings: "{}",
    import_spec: "raw",
    data_source_format: "json",
    data_raw: null,
  } as never,);

  await fixture.db.insertInto("chats",).values({
    id: CHAT_ID,
    name: "Queue Routes",
    type: "direct",
    mode: "direct",
    created_by: USER_ID,
    max_turns: null,
  } as never,).execute();
},);

afterEach(async () => {
  resetHarnessTurnQueue();
  resetHarnessAdminSettings();
  setTurnWorktreeListerForTests(null, process.cwd(),);
  await destroyTestDb(fixture,);
},);

describe("harnessQueueRoutes", () => {
  describe("authz", () => {
    it("denies a non-admin on every endpoint", async () => {
      composeQueue(stubDispatch().dispatch,);
      for (const role of ["user", "viewer", null,]) {
        const list = await hit(role, "GET", "/api/v1/harness/queue",);
        expect(list.status,).toBe(403,);

        const enqueue = await hit(role, "POST", "/api/v1/harness/queue", bodyWith("denied",),);
        expect(enqueue.status,).toBe(403,);

        const cancel = await hit(role, "POST", "/api/v1/harness/queue/turns/some-id/cancel",);
        expect(cancel.status,).toBe(403,);
      }
    });
  });

  describe("not composed", () => {
    it("reads 503 on every endpoint when the queue is not composed", async () => {
      expect(getHarnessTurnQueue(),).toBeNull();
      for (
        const res of [
          await hit("admin", "GET", "/api/v1/harness/queue",),
          await hit("admin", "POST", "/api/v1/harness/queue", bodyWith("inert",),),
          await hit("admin", "POST", "/api/v1/harness/queue/turns/some-id/cancel",),
        ]
      ) {
        expect(res.status,).toBe(503,);
      }
    });

    it("answers with the queue-specific 503 payload", async () => {
      const res = await hit("admin", "GET", "/api/v1/harness/queue",);
      expect(res.status,).toBe(503,);

      const body = await res.json() as { error: string; code: string };
      expect(body.error,).toBe(QUEUE_NOT_COMPOSED.message,);
      expect(body.code,).toBe(QUEUE_NOT_COMPOSED.code,);
      // The queue surface stays distinguishable from the runtime surface.
      expect(body.error,).not.toBe(NOT_COMPOSED.message,);
    });
  });

  describe("enqueue + list", () => {
    it("enqueues a batch and lists its turns", async () => {
      const stub = stubDispatch();
      composeQueue(stub.dispatch,);

      const res = await hit("admin", "POST", "/api/v1/harness/queue", bodyWith("listed", 7,),);
      expect(res.status,).toBe(200,);
      const enqueued = await res.json() as { batchId: string; turnIds: string[] };
      expect(enqueued.turnIds,).toHaveLength(1,);

      // The turn runs under the request's principal — after one event-loop
      // turn (the pump is fired-and-forgotten inside the handler).
      await flush();
      expect(stub.calls,).toHaveLength(1,);
      expect(stub.calls[0]?.userId,).toBe(USER_ID,);
      expect(stub.calls[0]?.role,).toBe("admin",);

      await flush();
      const list = await hit("admin", "GET", "/api/v1/harness/queue",);
      expect(list.status,).toBe(200,);
      const { items, } = await list.json() as {
        items: { id: string; status: string; profile: string; batchId: string; priority: number }[];
      };

      expect(items,).toHaveLength(1,);
      expect(items[0],).toMatchObject({
        id: enqueued.turnIds[0],
        status: "running",
        profile: "omp",
        batchId: enqueued.batchId,
        priority: 7,
      },);
    });

    it("forwards the personaId to dispatch", async () => {
      const stub = stubDispatch();
      composeQueue(stub.dispatch,);

      const res = await hit("admin", "POST", "/api/v1/harness/queue", {
        turns: [{ profile: "omp", prompt: "voiced", chatId: CHAT_ID, actorId: ACTOR_ID, personaId: "persona-1", },],
      },);

      expect(res.status,).toBe(200,);

      await flush();
      expect(stub.calls[0]?.personaId,).toBe("persona-1",);
      stub.settle("voiced", "msg-voiced",);
    });

    it("rejects credential-bearing fields instead of forwarding them", async () => {
      const stub = stubDispatch();
      composeQueue(stub.dispatch,);
      const placeholder = "sk-placeholder-not-a-real-secret";

      const res = await hit("admin", "POST", "/api/v1/harness/queue", {
        turns: [{
          profile: "omp",
          prompt: "leak",
          chatId: CHAT_ID,
          actorId: ACTOR_ID,
          env: [{ name: "API_TOKEN", value: placeholder, },],
        },],
        token: placeholder,
      },);

      expect(res.status,).toBe(400,);
      const text = await res.text();
      expect(text,).not.toContain(placeholder,);
      expect(text,).toContain("credential-bearing",);

      // Nothing was queued or dispatched.
      await flush();
      expect(stub.calls,).toHaveLength(0,);
      const list = await hit("admin", "GET", "/api/v1/harness/queue",);
      expect((await list.json() as { items: unknown[] }).items,).toHaveLength(0,);
    });

    it("rejects an empty batch with 400", async () => {
      composeQueue(stubDispatch().dispatch,);
      const res = await hit("admin", "POST", "/api/v1/harness/queue", { turns: [], },);
      expect(res.status,).toBe(400,);
    });

    it("scopes the listing to ?batchId=", async () => {
      const stub = stubDispatch();
      composeQueue(stub.dispatch,);

      const firstRes = await hit("admin", "POST", "/api/v1/harness/queue", bodyWith("one",),);
      const first = await firstRes.json() as { batchId: string };
      const secondRes = await hit("admin", "POST", "/api/v1/harness/queue", bodyWith("two",),);
      const second = await secondRes.json() as { batchId: string };
      expect(first.batchId,).not.toBe(second.batchId,);

      // The claims must exist before the gates can be settled.
      await flush();

      const list = await hit("admin", "GET", `/api/v1/harness/queue?batchId=${first.batchId}`,);
      const { items, } = await list.json() as { items: { prompt: string }[] };
      expect(items,).toHaveLength(1,);
      expect(items[0]?.prompt,).toBe("one",);

      // "two" rides the SAME profile, so it stays queued behind "one" (the
      // per-profile lock, not the global cap) — it never dispatches, so only
      // "one" has a gate to settle.
      stub.settle("one", "m1",);
    });
  });

  describe("occupancy", () => {
    it("reports live shared and per-profile facts on GET", async () => {
      const stub = stubDispatch();
      const budget = createSharedAdmissionBudget(4,);
      composeQueue(stub.dispatch, undefined, budget,);

      const enqueued = await hit("admin", "POST", "/api/v1/harness/queue", bodyWith("occupancy",),);
      expect(enqueued.status,).toBe(200,);
      await flush();

      const list = await hit("admin", "GET", "/api/v1/harness/queue",);
      expect(list.status,).toBe(200,);
      const { items, occupancy, } = await list.json() as {
        items: { id: string; status: string }[];
        occupancy: HarnessQueueOccupancy;
      };

      expect(items,).toHaveLength(1,);
      expect(items[0]?.status,).toBe("running",);
      expect(occupancy.shared,).toEqual({ inUse: 1, ceiling: 4, },);
      expect(occupancy.byProfile,).toEqual([{ profile: "omp", queued: 0, running: 1, },],);

      stub.settle("occupancy", "m-occupancy",);
      await flush();
    });
  });

  describe("model and priority inputs", () => {
    it("accepts a configured model/priority and rejects an unknown model", async () => {
      const stub = stubDispatch();
      composeQueue(stub.dispatch,);
      const turn = { profile: "omp", prompt: "routed", chatId: CHAT_ID, actorId: ACTOR_ID, };

      const ok = await hit("admin", "POST", "/api/v1/harness/queue", {
        turns: [{ ...turn, model: "zai/flash", priority: 2, },],
      },);

      expect(ok.status,).toBe(200,);

      const bad = await hit("admin", "POST", "/api/v1/harness/queue", {
        turns: [{ ...turn, model: "zai/ghost", },],
      },);

      expect(bad.status,).toBe(400,);
      expect(JSON.stringify(await bad.json(),),).toContain("model_not_allowed",);
      await flush();
      expect(stub.calls,).toHaveLength(1,);
    });
  });

  describe("effort input", () => {
    const turn = { profile: "omp", prompt: "effort", chatId: CHAT_ID, actorId: ACTOR_ID, };

    it("accepts a valid effort, persists it and hands it to dispatch", async () => {
      const stub = stubDispatch();
      composeQueue(stub.dispatch,);

      const res = await hit("admin", "POST", "/api/v1/harness/queue", { turns: [{ ...turn, effort: "high", },], },);
      expect(res.status,).toBe(200,);

      await stub.waitForCall();
      expect(stub.calls[0]?.effort,).toBe("high",);
      const row = await fixture.db
        .selectFrom("harness_queue_turns",)
        .select("effort",)
        .executeTakeFirst();

      expect(row?.effort,).toBe("high",);

      stub.settle("effort", "m1",);
      await flush();
    });

    it("rejects an unknown effort at the schema boundary", async () => {
      composeQueue(stubDispatch().dispatch,);

      const res = await hit("admin", "POST", "/api/v1/harness/queue", {
        turns: [{ ...turn, effort: "extreme", },],
      },);

      expect(res.status,).toBe(422,);
    });

    it("leaves effort unset when omitted", async () => {
      const stub = stubDispatch();
      composeQueue(stub.dispatch,);

      const res = await hit("admin", "POST", "/api/v1/harness/queue", bodyWith("plain",),);
      expect(res.status,).toBe(200,);

      await stub.waitForCall();
      expect(stub.calls[0]?.effort,).toBeUndefined();
      const row = await fixture.db
        .selectFrom("harness_queue_turns",)
        .select("effort",)
        .executeTakeFirst();

      expect(row?.effort,).toBeNull();

      stub.settle("plain", "m1",);
      await flush();
    });
  });

  describe("cancel", () => {
    it("404s an unknown turn, cancels a running child with no live session, 200s a queued one", async () => {
      const stub = stubDispatch();
      composeQueue(stub.dispatch, 1,);

      const res = await hit("admin", "POST", "/api/v1/harness/queue", {
        turns: [
          { profile: "omp", prompt: "head", chatId: CHAT_ID, actorId: ACTOR_ID, },
          { profile: "omp", prompt: "tail", chatId: CHAT_ID, actorId: ACTOR_ID, },
        ],
      },);

      const { turnIds, } = await res.json() as { turnIds: string[] };
      await flush();

      const missing = await hit("admin", "POST", "/api/v1/harness/queue/turns/no-such/cancel",);
      expect(missing.status,).toBe(404,);

      // Cap 1: "head" claimed (running), "tail" queued — a running turn with
      // no signalable adapter (delegated child) still cancels via the queue
      // store; the late dispatch completion must not overwrite it.
      const running = await hit("admin", "POST", `/api/v1/harness/queue/turns/${turnIds[0]}/cancel`,);
      expect(running.status,).toBe(200,);
      expect(await running.json(),).toMatchObject({ ok: true, },);

      const queued = await hit("admin", "POST", `/api/v1/harness/queue/turns/${turnIds[1]}/cancel`,);
      expect(queued.status,).toBe(200,);
      // jsonResponse wraps the data with the API-version meta envelope.
      expect(await queued.json(),).toMatchObject({ ok: true, },);

      stub.settle("head", "m1",);
    });
  });

  describe("priority", () => {
    async function enqueuePair(): Promise<{ turnIds: string[]; settle: (prompt: string, messageId: string,) => void }> {
      const stub = stubDispatch();
      composeQueue(stub.dispatch, 1,);
      const res = await hit("admin", "POST", "/api/v1/harness/queue", {
        turns: [
          { profile: "omp", prompt: "head", chatId: CHAT_ID, actorId: ACTOR_ID, },
          { profile: "omp", prompt: "tail", chatId: CHAT_ID, actorId: ACTOR_ID, },
        ],
      },);

      const { turnIds, } = await res.json() as { turnIds: string[] };
      await flush();
      return { turnIds, settle: stub.settle, };
    }

    it("200s a queued turn, 409s a running one, 404s an unknown id", async () => {
      const { turnIds: [head, tail,], settle, } = await enqueuePair();

      const queued = await hit("admin", "POST", `/api/v1/harness/queue/turns/${tail}/priority`, { priority: 5, },);
      expect(queued.status,).toBe(200,);
      expect(await queued.json(),).toMatchObject({ ok: true, },);
      const row = await fixture.db
        .selectFrom("harness_queue_turns",)
        .select("priority",)
        .where("id", "=", tail!,)
        .executeTakeFirst();

      expect(row?.priority,).toBe(5,);

      const running = await hit("admin", "POST", `/api/v1/harness/queue/turns/${head}/priority`, { priority: 5, },);
      expect(running.status,).toBe(409,);

      const missing = await hit("admin", "POST", "/api/v1/harness/queue/turns/no-such/priority", { priority: 5, },);
      expect(missing.status,).toBe(404,);

      settle("head", "m1",);
    });

    it("rejects a non-integer priority at the schema boundary", async () => {
      composeQueue(stubDispatch().dispatch,);
      const res = await hit("admin", "POST", "/api/v1/harness/queue/turns/some-id/priority", { priority: 1.5, },);
      expect(res.status,).toBe(422,);
    });

    it("denies a non-admin", async () => {
      composeQueue(stubDispatch().dispatch,);
      const res = await hit("user", "POST", "/api/v1/harness/queue/turns/some-id/priority", { priority: 5, },);
      expect(res.status,).toBe(403,);
    });
  });

  describe("interrupt", () => {
    /** Seed a running row owned by ANOTHER instance, outside this queue's in-flight map. */
    async function seedForeignRunning(): Promise<string> {
      const id = "foreign-running";
      await insertQueuedTurns(fixture.db, [{
        id,
        batchId: "batch-foreign",
        profile: "omp",
        prompt: "foreign",
        chatId: CHAT_ID,
        actorId: ACTOR_ID,
        requestedBy: USER_ID,
        requestedRole: "admin",
        createdAt: "2026-01-01T00:00:00.000Z",
      },],);

      await fixture.db
        .updateTable("harness_queue_turns",)
        .set({
          status: HarnessQueueTurnStatus.Running,
          started_at: "2026-01-01T00:00:01.000Z",
          owner_slug: "other-instance",
        },)
        .where("id", "=", id,)
        .execute();

      // Compose AFTER the row is already running: the boot pump is detached,
      // so composing first could claim the row between insert and update.
      composeQueue(stubDispatch().dispatch,);
      return id;
    }

    it("interrupts a running turn cancel refuses, 404s an unknown id, denies a non-admin", async () => {
      const id = await seedForeignRunning();

      const denied = await hit("user", "POST", `/api/v1/harness/queue/turns/${id}/interrupt`,);
      expect(denied.status,).toBe(403,);

      const cancelled = await hit("admin", "POST", `/api/v1/harness/queue/turns/${id}/cancel`,);
      expect(cancelled.status,).toBe(409,);

      const interrupted = await hit("admin", "POST", `/api/v1/harness/queue/turns/${id}/interrupt`, {
        reason: "operator stop",
      },);

      expect(interrupted.status,).toBe(200,);
      expect(await interrupted.json(),).toMatchObject({ ok: true, },);

      const missing = await hit("admin", "POST", "/api/v1/harness/queue/turns/no-such/interrupt",);
      expect(missing.status,).toBe(404,);
    });

    it("interrupts a running turn with NO body (the TUI interruptQueueTurn shape)", async () => {
      const id = await seedForeignRunning();

      const res = await hit("admin", "POST", `/api/v1/harness/queue/turns/${id}/interrupt`,);
      expect(res.status,).toBe(200,);
      expect(await res.json(),).toMatchObject({ ok: true, },);
    });
  });

  describe("status filter", () => {
    it("filters queued-only, rejects an unknown status, combines with batchId", async () => {
      const stub = stubDispatch();
      composeQueue(stub.dispatch, 1,);
      const res = await hit("admin", "POST", "/api/v1/harness/queue", {
        turns: [
          { profile: "omp", prompt: "head", chatId: CHAT_ID, actorId: ACTOR_ID, },
          { profile: "omp", prompt: "tail", chatId: CHAT_ID, actorId: ACTOR_ID, },
        ],
      },);

      const { batchId, turnIds, } = await res.json() as { batchId: string; turnIds: string[] };
      await flush();

      const queued = await hit("admin", "GET", "/api/v1/harness/queue?status=queued",);
      expect(queued.status,).toBe(200,);
      const queuedBody = await queued.json() as { items: { id: string; status: string }[] };
      expect(queuedBody.items.map((item,) => item.id),).toEqual([turnIds[1]!,],);

      const bad = await hit("admin", "GET", "/api/v1/harness/queue?status=bogus",);
      expect(bad.status,).toBe(422,);

      const combined = await hit(
        "admin",
        "GET",
        `/api/v1/harness/queue?batchId=${batchId}&status=running&limit=1`,
      );

      const combinedBody = await combined.json() as { items: { id: string }[] };
      expect(combinedBody.items.map((item,) => item.id),).toEqual([turnIds[0]!,],);

      stub.settle("head", "m1",);
    });
  });

  describe("worktree refs", () => {
    it("rejects a path-shaped ref at the schema boundary", async () => {
      composeQueue(stubDispatch().dispatch,);
      const body = bodyWith("traversal",);
      const res = await hit("admin", "POST", "/api/v1/harness/queue", {
        ...body,
        turns: [{ ...body.turns[0], worktreeRef: "../private", },],
      },);

      expect(res.status,).toBe(400,);
    });

    it("resolves the ref server-side and stores only the canonical branch", async () => {
      // The route resolves against the SERVER cwd, so the fixture worktree
      // must live under that checkout's canonical tree/ directory.
      const repoRoot = process.cwd();
      const treeRoot = join(repoRoot, "tree",);
      const createdTree = !existsSync(treeRoot,);
      mkdirSync(treeRoot, { recursive: true, },);
      const root = mkdtempSync(join(treeRoot, "route-wt-",),);
      const branch = basename(root,);
      setTurnWorktreeListerForTests(() =>
        [
          `worktree ${repoRoot}`,
          "HEAD abc",
          "branch refs/heads/main-checkout",
          "",
          `worktree ${root}`,
          "HEAD abc",
          `branch refs/heads/${branch}`,
          "",
        ].join("\n",), repoRoot,);

      try {
        const stub = stubDispatch();
        composeQueue(stub.dispatch,);
        const body = bodyWith("route-wt",);
        const res = await hit("admin", "POST", "/api/v1/harness/queue", {
          ...body,
          turns: [{ ...body.turns[0], worktreeRef: branch, },],
        },);

        expect(res.status,).toBe(200,);

        // The route resolver, the claim and the queue's re-resolve each add
        // an async hop; the stub signals the exact hop, no timed wait.
        await stub.waitForCall();
        expect(stub.calls,).toHaveLength(1,);
        expect(stub.calls[0]?.worktreeRef,).toBe(branch,);
        expect(stub.calls[0]?.worktreeRoot,).toBe(root,);
        const row = await fixture.db
          .selectFrom("harness_queue_turns",)
          .select("worktree_ref",)
          .executeTakeFirst();

        expect(row?.worktree_ref,).toBe(branch,);

        stub.settle("route-wt", "m1",);
        await flush();
      } finally {
        rmSync(root, { recursive: true, force: true, },);
        if (createdTree) { rmSync(treeRoot, { recursive: true, force: true, },); }
      }
    });
  });
});

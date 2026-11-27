// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the boot restart-recovery registry.
 *
 * Part A exercises the runner with fake reconcilers and a capturing fake
 * logger (order, short-circuit on failure, logging contract). Part B runs the
 * real boot reconciler list against a migrated in-memory DB with one seeded
 * in-flight row per new store.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { FragmentOperation, FragmentStatus, GenerationStatus, SceneMode, SceneStatus, } from "../db/enums-generation";
import type { DB, } from "../db/schema";
import { RESTART_INTERRUPTED_REASON, } from "../generation/cancellation-tracker/restart-reconcile";
import type { Logger, } from "../logger";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import {
  insertScenarioFragments,
  insertScenarios,
  insertScenarioScenes,
  insertUsers,
  insertWorlds,
} from "../test-utils/insert-helpers";
import {
  createBootReconcilers,
  type RestartContext,
  type RestartReconciler,
  runRestartRecovery,
} from "./restart-recovery";

interface LogCall {
  message: string;
  meta: Record<string, unknown>;
}

interface LoggerStub extends Logger {
  calls: LogCall[];
}

function makeLogger(): LoggerStub {
  const calls: LogCall[] = [];
  const stub: LoggerStub = {
    calls,
    trace: () => {},
    debug: () => {},
    info: (message, meta,) => {
      calls.push({ message: String(message,), meta: meta ?? {}, },);
    },
    warn: (message, meta,) => {
      calls.push({ message: String(message,), meta: meta ?? {}, },);
    },
    error: () => {},
    fatal: () => {},
    child: () => stub,
    addTransport: () => {},
    setBindings: () => {},
    setLevel: () => {},
    flush: async () => {},
  };

  return stub;
}

function fakeReconciler(
  id: string,
  interrupted: number,
  extra?: Record<string, number>,
): RestartReconciler {
  return {
    id,
    run: async () => ({ interrupted, ...extra, }),
  };
}

describe("runRestartRecovery", () => {
  const context = (logger: LoggerStub,): RestartContext => ({ database: {} as Kysely<DB>, logger, });

  test("runs reconcilers sequentially in list order and reports their counts", async () => {
    const logger = makeLogger();
    const events: string[] = [];
    const first: RestartReconciler = {
      id: "first",
      run: async () => {
        const { promise, resolve, } = Promise.withResolvers<void>();
        setTimeout(resolve, 20,);
        await promise;
        events.push("first",);
        return { interrupted: 2, extra: 5, };
      },
    };

    const second: RestartReconciler = {
      id: "second",
      run: async () => {
        events.push("second",);
        return { interrupted: 0, };
      },
    };

    const report = await runRestartRecovery(context(logger,), [first, second,],);

    expect(events,).toEqual(["first", "second",],);
    expect(report,).toEqual({
      first: { interrupted: 2, extra: 5, },
      second: { interrupted: 0, },
    },);

    const infos = logger.calls.filter((call,) => call.message === "restart recovery complete");
    expect(infos.length,).toBe(1,);
    expect(infos[0]!.meta,).toEqual(report,);
    expect(logger.calls.some((call,) => call.message === "restart recovery interrupted in-flight work"),).toBe(true,);
  });

  test("a rejecting reconciler propagates and later reconcilers never run", async () => {
    const logger = makeLogger();
    const failure = new Error("dead store",);
    let secondRan = false;
    const failing: RestartReconciler = {
      id: "failing",
      run: async () => {
        throw failure;
      },
    };

    const second: RestartReconciler = {
      id: "second",
      run: async () => {
        secondRan = true;
        return { interrupted: 0, };
      },
    };

    await expect(runRestartRecovery(context(logger,), [failing, second,],),).rejects.toBe(failure,);
    expect(secondRan,).toBe(false,);
  });

  test("logs no warn line when every interrupted count is zero", async () => {
    const logger = makeLogger();
    await runRestartRecovery(context(logger,), [fakeReconciler("a", 0,),],);
    expect(logger.calls.filter((call,) => call.message === "restart recovery complete").length,).toBe(1,);
    expect(logger.calls.some((call,) => call.message === "restart recovery interrupted in-flight work"),).toBe(false,);
  });

  test("an empty list resolves to an empty report and still logs the info line", async () => {
    const logger = makeLogger();
    const report = await runRestartRecovery(context(logger,), [],);
    expect(report,).toEqual({},);
    expect(logger.calls.filter((call,) => call.message === "restart recovery complete").length,).toBe(1,);
  });
});

describe("createBootReconcilers", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  test("registers exactly the four boot sweeps in order", () => {
    expect(createBootReconcilers().map((reconciler,) => reconciler.id),).toEqual([
      "emotion-avatar-jobs",
      "generation-attempts",
      "request-results",
      "ivss-fragments",
    ],);
  });

  test("sweeps one seeded in-flight row per store to a terminal failed state", async () => {
    // FK parents for generation_attempts: users → chats → actors → messages.
    await db.insertInto("users",).values({
      id: "user-1",
      username: "test",
      display_name: "Test",
      role: "user",
      status: "active",
      settings: "{}",
    },).execute();

    await db.insertInto("chats",).values({
      id: "chat-1",
      name: "Test Chat",
      type: "direct",
      mode: "direct",
      created_by: "user-1",
    },).execute();

    await db.insertInto("actors",).values({
      id: "actor-1",
      actor_type: "character",
      display_name: "AI",
      agent_type: "ai",
      settings: "{}",
      row_version: 0,
      import_spec: "{}",
    },).execute();

    await db.insertInto("messages",).values({
      id: "msg-1",
      chat_id: "chat-1",
      actor_id: "actor-1",
      role: "assistant",
      content: "",
      content_type: "text",
      content_format: "markdown",
      content_encoding: "identity",
      status: "confirmed",
      visibility: "visible",
    },).execute();

    await db.insertInto("generation_attempts",).values({
      id: "attempt-1",
      chat_id: "chat-1",
      parent_message_id: "msg-1",
      actor_id: "actor-1",
      idempotency_key: "key-1",
      model_id: "test-model",
      provider: "test",
      status: GenerationStatus.Streaming,
      step_index: 0,
      total_steps: 1,
    },).execute();

    await db.insertInto("request_results",).values({
      id: "request-1",
      method: "POST",
      route_pattern: "/api/x",
      user_id: "user-1",
      status: "pending",
      progress: null,
      response_status: null,
      response_headers: null,
      response_body: null,
      error: null,
      started_at: new Date().toISOString(),
      completed_at: null,
      offloaded_at: null,
      offload_path: null,
    },).execute();

    const ownerId = await insertUsers(db, "owner-1", "Owner",);
    const worldId = await insertWorlds(db, ownerId, "World",);
    const scenarioId = await insertScenarios(db, worldId, ownerId, "Scenario",);
    const sceneId = await insertScenarioScenes(db, scenarioId, {
      mode: SceneMode.Image,
      status: SceneStatus.Rendering,
    },);

    const fragmentId = await insertScenarioFragments(
      db,
      sceneId,
      FragmentOperation.Render,
      "h3-local",
      "sha256:abc",
      { status: FragmentStatus.Queued, error: null, },
    );

    const logger = makeLogger();
    const report = await runRestartRecovery({ database: db, logger, }, createBootReconcilers(),);

    const attempt = await db.selectFrom("generation_attempts",).selectAll()
      .where("id", "=", "attempt-1",).executeTakeFirstOrThrow();

    expect(attempt.status,).toBe(GenerationStatus.Failed,);
    expect(attempt.error_message,).toBe(RESTART_INTERRUPTED_REASON,);
    const request = await db.selectFrom("request_results",).selectAll()
      .where("id", "=", "request-1",).executeTakeFirstOrThrow();

    expect(request.status,).toBe("failed",);
    expect(request.error,).toBe(RESTART_INTERRUPTED_REASON,);
    const fragment = await db.selectFrom("scenario_fragments",).selectAll()
      .where("id", "=", fragmentId,).executeTakeFirstOrThrow();

    expect(fragment.status,).toBe(FragmentStatus.Failed,);
    expect(fragment.error,).toBe(RESTART_INTERRUPTED_REASON,);

    expect(report["emotion-avatar-jobs"],).toEqual({ cached: 0, interrupted: 0, },);
    expect(report["generation-attempts"],).toEqual({ interrupted: 1, },);
    expect(report["request-results"],).toEqual({ interrupted: 1, },);
    expect(report["ivss-fragments"],).toEqual({ interrupted: 1, scenesFailed: 1, },);
    expect(logger.calls.some((call,) => call.message === "restart recovery interrupted in-flight work"),).toBe(true,);

    const second = await runRestartRecovery({ database: db, logger, }, createBootReconcilers(),);
    expect(second["emotion-avatar-jobs"]?.interrupted,).toBe(0,);
    expect(second["generation-attempts"]?.interrupted,).toBe(0,);
    expect(second["request-results"]?.interrupted,).toBe(0,);
    expect(second["ivss-fragments"]?.interrupted,).toBe(0,);
  });
});

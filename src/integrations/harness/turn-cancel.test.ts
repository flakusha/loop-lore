// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct harness turn-cancel tests (TASK-harness-turn-cancel, AC3): a
 * cancel keyed by turn id ends the stream with a cancelled stop reason,
 * emits the `harness-turn-end` frame, leaves exactly one run/call record
 * (no orphaned exec-log rows), and a foreign caller is refused at cancel
 * time. The adapter blocks in prompt() until cancel() releases it — the
 * same `session/cancel` shape a real harness answers with.
 *
 * Resource contract: ONE in-memory migrated DB per test (own ids), the
 * process-shared admin-settings store seeded/reset around every test, an
 * in-memory fake adapter, one exec-log file in a temp dir, and the per-chat
 * stream buffer this file creates and removes. No child process, no ports.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, } from "node:fs";
import { join, } from "node:path";
import type { HarnessAcpConfig, } from "../../config/schema/harness";
import { getOrCreateBuffer, removeBuffer, } from "../../generation/stream-buffer";
import { resetExecLogPath, setExecLogPath, } from "../../harness/exec-log";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, } from "../../test-utils/insert-helpers";
import { appTmpRoot, } from "../../test-utils/tmp-root";
import { type HarnessAdapterFactory, } from "./adapter-types";
import { initHarnessAdminSettings, resetHarnessAdminSettings, } from "./admin-settings";
import { dispatchHarnessTurn, } from "./dispatch";
import { fakeAdapter, } from "./fakes";
import { cancelLiveHarnessTurn, liveTurnCancelMeta, registerLiveHarnessTurn, } from "./live-turns";
import { createHarnessRuntime, } from "./runtime";

let userId: string;
let actorId: string;
let chatId: string;
let tag = "";
let idCounter = 0;
let fixture: TestDb;
let execLog = "";

/** The ACP config the admin store and the runtime are seeded with. */
function acpConfig(): HarnessAcpConfig {
  return {
    enabled: true,
    profiles: [{
      name: "omp",
      command: ["omp",],
      fs: false,
      tiers: { fast: { model: "zai/flash", capabilities: ["tools",], }, },
      tosGrayzoneAcknowledged: true,
    },],
  };
}

/** The exec-log lines the dispatch wrote; none when the file was never created. */
function execLines(): Array<Record<string, unknown>> {
  if (!existsSync(execLog,)) { return []; }
  return readFileSync(execLog, "utf8",)
    .split("\n",)
    .filter((line,) => line.trim().length > 0)
    .map((line,) => JSON.parse(line,) as Record<string, unknown>);
}

/**
 * A factory whose adapter blocks inside prompt() until cancel() releases
 * it with a cancelled finish — the session/cancel shape. `entered`
 * resolves when prompt() is reached; `release` unblocks without a cancel
 * (test cleanup only).
 */
function blockingHarness(): {
  factory: HarnessAdapterFactory;
  entered: Promise<void>;
  release: () => void;
  cancels: () => number;
} {
  const enteredGate = Promise.withResolvers<void>();
  const releaseGate = Promise.withResolvers<void>();
  const entered = enteredGate.promise;
  const gate = releaseGate.promise;
  const enteredResolve = enteredGate.resolve;
  const releaseResolve = releaseGate.resolve;
  const { adapter: base, log, } = fakeAdapter({ models: ["zai/flash",], reply: "partial", },);
  const adapter = {
    ...base,
    prompt: async () => {
      enteredResolve();
      await gate;
      return {
        text: "partial",
        stopReason: "cancelled",
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, },
        costUsd: null,
        acpSessionId: "fake-session",
        transcript: { text: "partial", thinking: [], modes: [], toolCalls: [], toolResults: [], },
      };
    },
    cancel: async () => {
      log.cancels += 1;
      releaseResolve();
    },
  };

  return {
    factory: async () => adapter,
    entered,
    release: () => releaseResolve(),
    cancels: () => log.cancels,
  };
}

/** Dispatch one blocking turn under the fixture owner; resolves when it lands. */
function startBlockingTurn(factory: HarnessAdapterFactory, turnKey: string,) {
  const runtime = createHarnessRuntime({ acp: acpConfig(), factory, },);
  return dispatchHarnessTurn({
    runtime,
    role: "solo",
    userId,
    profile: "omp",
    prompt: "work until stopped",
    database: fixture.db,
    chatId,
    actorId,
    turnKey,
  },);
}

beforeEach(async () => {
  tag = `c${++idCounter}`;
  userId = `user-harness-cancel-${tag}`;
  actorId = `actor-harness-cancel-${tag}`;
  chatId = `chat-harness-cancel-${tag}`;
  fixture = await createTestDb();
  execLog = join(mkdtempSync(join(appTmpRoot("harness",), "harness-cancel-",),), "executions.jsonl",);
  setExecLogPath(execLog,);
  initHarnessAdminSettings(acpConfig(),);

  await fixture.db.insertInto("users",).values({
    id: userId,
    username: `harness-cancel-${tag}`,
    display_name: "Harness Cancel",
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
    name: "Harness Cancel",
    type: "direct",
    mode: "direct",
    created_by: userId,
    max_turns: null,
  } as never,).execute();
},);

afterEach(async () => {
  resetHarnessAdminSettings();
  resetExecLogPath();
  removeBuffer(chatId,);
  rmSync(join(execLog, "..",), { recursive: true, force: true, },);
  await destroyTestDb(fixture,);
},);

describe("direct harness turn cancel", () => {
  it("ends the stream cancelled, emits harness-turn-end, records exactly one run", async () => {
    const blocking = blockingHarness();
    const buffer = getOrCreateBuffer(chatId,);
    const pending = startBlockingTurn(blocking.factory, "cancel-turn-1",);
    try {
      await blocking.entered;

      const started = buffer.replay().find((event,) => event.type === "harness-turn-started");
      expect(started,).toBeDefined();
      expect(JSON.parse(started!.html,) as Record<string, unknown>,).toEqual({ turnId: "cancel-turn-1", },);

      const outcome = await cancelLiveHarnessTurn({
        database: fixture.db,
        turnId: "cancel-turn-1",
        chatId,
        userId,
      },);

      expect(outcome,).toEqual({ ok: true, state: "cancelled", },);
      expect(blocking.cancels(),).toBeGreaterThan(0,);

      const dispatched = await pending;
      expect(dispatched.turn.result.stopReason,).toBe("cancelled",);

      const end = buffer.replay().find((event,) => event.type === "harness-turn-end");
      expect(end,).toBeDefined();
      expect(JSON.parse(end!.html,) as Record<string, unknown>,).toMatchObject({
        messageId: dispatched.messageId,
        stopReason: "cancelled",
      },);

      // No orphaned bookkeeping: one run row, one exec-log line, and the
      // started/cancelled event pair the ordinary dispatch tail records.
      const runs = await fixture.db
        .selectFrom("harness_runs",)
        .select(["id", "turn_id",],)
        .where("turn_id", "=", "cancel-turn-1",)
        .execute();

      expect(runs,).toHaveLength(1,);
      expect(execLines().filter((line,) => line.turn_id === "cancel-turn-1"),).toHaveLength(1,);

      const events = await fixture.db
        .selectFrom("telemetry_events",)
        .select(["event_type",],)
        .where("event_type", "like", "harness.turn.%",)
        .execute();

      expect(events.map((row,) => row.event_type).sort(),).toEqual([
        "harness.turn.cancelled",
        "harness.turn.started",
      ],);

      const again = await cancelLiveHarnessTurn({
        database: fixture.db,
        turnId: "cancel-turn-1",
        chatId,
        userId,
      },);

      expect(again,).toEqual({ ok: true, state: "already-finished", },);
    } finally {
      blocking.release();
      await pending.catch(() => undefined);
    }
  });

  it("refuses a foreign caller at cancel time and leaves the turn running", async () => {
    const foreignId = `user-harness-cancel-foreign-${tag}`;
    await fixture.db.insertInto("users",).values({
      id: foreignId,
      username: `harness-cancel-foreign-${tag}`,
      display_name: "Foreign",
      role: "user",
      status: "active",
      settings: "{}",
    },).execute();

    const blocking = blockingHarness();
    const pending = startBlockingTurn(blocking.factory, "cancel-turn-2",);
    try {
      await blocking.entered;

      const refused = await cancelLiveHarnessTurn({
        database: fixture.db,
        turnId: "cancel-turn-2",
        chatId,
        userId: foreignId,
      },);

      expect(refused.ok,).toBe(false,);
      expect(refused.state,).toBe("forbidden",);
      expect(blocking.cancels(),).toBe(0,);

      const outcome = await cancelLiveHarnessTurn({
        database: fixture.db,
        turnId: "cancel-turn-2",
        chatId,
        userId,
      },);

      expect(outcome,).toEqual({ ok: true, state: "cancelled", },);
      expect((await pending).turn.result.stopReason,).toBe("cancelled",);
    } finally {
      blocking.release();
      await pending.catch(() => undefined);
    }
  });

  it("reads an unknown turn id as not-found", async () => {
    const outcome = await cancelLiveHarnessTurn({
      database: fixture.db,
      turnId: "cancel-turn-never-ran",
      chatId,
      userId,
    },);

    expect(outcome.ok,).toBe(false,);
    expect(outcome.state,).toBe("not-found",);
  });

  it("stores cancel metadata and uses the reason as the abort reason", async () => {
    const turnId = `cancel-turn-meta-${tag}`;
    const { turn, unregister, } = registerLiveHarnessTurn({
      turnId,
      chatId,
      userId,
      actorId,
      profile: "omp",
      cancelShared: () => undefined,
    },);

    try {
      const outcome = await cancelLiveHarnessTurn({
        database: fixture.db,
        turnId,
        chatId,
        userId,
        reason: "user_cancel",
        source: "user",
        detail: "User cancelled generation",
      },);

      expect(outcome,).toEqual({ ok: true, state: "cancelled", },);
      expect(turn.entry.abortController.signal.reason,).toBe("user_cancel",);
      expect(liveTurnCancelMeta(turnId,),).toEqual({
        reason: "user_cancel",
        source: "user",
        detail: "User cancelled generation",
      },);
    } finally {
      unregister();
    }
  });

  it("bounds cancel metadata fields to 128 characters", async () => {
    const turnId = `cancel-turn-meta-bounds-${tag}`;
    const { turn, unregister, } = registerLiveHarnessTurn({
      turnId,
      chatId,
      userId,
      actorId,
      profile: "omp",
      cancelShared: () => undefined,
    },);

    try {
      const outcome = await cancelLiveHarnessTurn({
        database: fixture.db,
        turnId,
        chatId,
        userId,
        reason: "r".repeat(200,),
        source: "s".repeat(200,),
        detail: "d".repeat(400,),
      },);

      expect(outcome,).toEqual({ ok: true, state: "cancelled", },);
      expect(turn.entry.abortController.signal.reason,).toBe("r".repeat(128,),);
      expect(liveTurnCancelMeta(turnId,),).toEqual({
        reason: "r".repeat(128,),
        source: "s".repeat(128,),
        detail: "d".repeat(128,),
      },);
    } finally {
      unregister();
    }
  });

  it("uses the default reason and stores no metadata when fields are blank", async () => {
    const turnId = `cancel-turn-meta-empty-${tag}`;
    const { turn, unregister, } = registerLiveHarnessTurn({
      turnId,
      chatId,
      userId,
      actorId,
      profile: "omp",
      cancelShared: () => undefined,
    },);

    try {
      const outcome = await cancelLiveHarnessTurn({
        database: fixture.db,
        turnId,
        chatId,
        userId,
        reason: "   ",
        source: "",
      },);

      expect(outcome,).toEqual({ ok: true, state: "cancelled", },);
      expect(turn.entry.abortController.signal.reason,).toBe("cancelled by caller",);
      expect(liveTurnCancelMeta(turnId,),).toBeUndefined();
    } finally {
      unregister();
    }
  });
});

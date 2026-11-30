// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the boot path of `initHarnessTurnQueue`: a rejected
 * `recoverAndPump()` must be reported through the queue logger (error level,
 * greppable message) and never escape as an unhandled rejection or block
 * boot; a resolving recovery logs nothing.
 *
 * Resource contract (parallel-safe): each test gets its own in-memory DB
 * fixture (created in beforeEach, released via destroyTestDb in afterEach)
 * and its own capturing global logger (a silent one between tests). The
 * composition singleton is reset in a finally so no state leaks across tests.
 * Settlement of the boot promise is awaited through real signals (the
 * capture transport and the queue's own idle drain), not wall-clock sleeps.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import {
  createLogger,
  getChildLogger,
  type LogEntry,
  type Logger,
  setGlobalLogger,
} from "../../logger";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  getHarnessTurnQueue,
  initHarnessTurnQueue,
  resetHarnessTurnQueue,
} from "./queue";
import { type HarnessRuntime, } from "./runtime";

// Silent global logger outside log-asserting tests: the real call sites stay
// covered without console noise or IO.
setGlobalLogger(createLogger({ console: false, dbEnabled: false, level: "error", },),);

/** The log entries the current test captured. */
let logEntries: LogEntry[] = [];

/** Resolves on the first captured entry, so tests await a real signal. */
let firstEntry: PromiseWithResolvers<LogEntry> | null = null;

/**
 * Install a capturing global logger, so the queue's boot log entries are
 * readable. The queue logs through the memoized `harness-queue` child, so
 * the capture transport rides that child.
 */
function captureLogs(): void {
  setGlobalLogger(createLogger({ console: false, dbEnabled: false, level: "info", },),);
  logEntries = [];
  firstEntry = Promise.withResolvers<LogEntry>();
  const capture: Logger | null = getChildLogger("harness-queue",);
  capture?.addTransport({
    name: "capture",
    write: (entry,) => {
      logEntries.push(entry,);
      firstEntry?.resolve(entry,);
      return Promise.resolve();
    },
    flush: () => Promise.resolve(),
  },);
}

interface InterruptedSelect {
  select(): InterruptedSelect;
  where(): InterruptedSelect;
  execute(): Promise<{ id: string }[]>;
}

/**
 * Recovery lists interrupted turns before updating them. One listed row lets
 * the injected updateTable failure reach boot recovery as the intended error.
 * @throws The injected failure when recovery calls updateTable.
 */
function failingRecoveryDb(failure: unknown,): Kysely<DB> {
  const select: InterruptedSelect = {
    select: () => select,
    where: () => select,
    execute: async () => [{ id: "turn-1", },],
  };

  return {
    selectFrom: (): InterruptedSelect => select,
    updateTable: (): never => {
      throw failure;
    },
  } as unknown as Kysely<DB>;
}

describe("initHarnessTurnQueue boot recovery", () => {
  let fixture: TestDb;

  beforeEach(async () => {
    fixture = await createTestDb();
    captureLogs();
  },);

  afterEach(async () => {
    resetHarnessTurnQueue();
    await destroyTestDb(fixture,);
    setGlobalLogger(createLogger({ console: false, dbEnabled: false, level: "error", },),);
  },);

  test("a rejected recovery is reported once at error level and boot proceeds", async () => {
    const failure = new Error("dead store",);
    const brokenDb = failingRecoveryDb(failure,);

    // Composing must resolve synchronously even though recovery will reject.
    expect(() => initHarnessTurnQueue({ database: brokenDb, runtime: () => null as unknown as HarnessRuntime, },)).not
      .toThrow();

    expect(getHarnessTurnQueue(),).not.toBeNull();

    // The catch reports through the logger: the entry IS the settlement signal.
    await firstEntry?.promise;

    expect(logEntries,).toHaveLength(1,);
    // LogEntry.level is numeric (40 = error); assert the error threshold.
    expect(logEntries[0]?.level,).toBe(40,);
    expect(logEntries[0]?.message,).toContain("harness queue boot recovery failed",);
    // The error rides the entry, not just the message.
    expect(JSON.stringify(logEntries[0],),).toContain("dead store",);
  });

  test("a non-Error rejection still reaches the log via metadata", async () => {
    const brokenDb = failingRecoveryDb("string failure",);

    initHarnessTurnQueue({ database: brokenDb, runtime: () => null as unknown as HarnessRuntime, },);

    // The catch reports through the logger: the entry IS the settlement signal.
    await firstEntry?.promise;

    expect(logEntries,).toHaveLength(1,);
    expect(logEntries[0]?.level,).toBe(40,);
    expect(logEntries[0]?.message,).toContain("harness queue boot recovery failed",);
    expect(JSON.stringify(logEntries[0],),).toContain("string failure",);
  });

  test("a resolving recovery emits no error log", () => {
    initHarnessTurnQueue({ database: fixture.db, runtime: () => null as unknown as HarnessRuntime, },);
    const queue = getHarnessTurnQueue();
    expect(queue,).not.toBeNull();

    // Recovery precedes the pump, so a drained queue proves the boot promise
    // passed recovery: any rejection would already have logged an error entry.
    return queue!.idle().then(() => {
      expect(logEntries,).toHaveLength(0,);
    },);
  });
});

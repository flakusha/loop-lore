// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Composition assertion: `createApp` owns exactly ONE hourly sweep of
 * `rsi_agent_worktrees`. Two independent timers used to sweep the same rows.
 *
 * `mock.module` is process-global, so this file is isolate-only (the canonical
 * gate runs with `--isolate`); `describeOrSkip` keeps a plain run clean.
 */
import { expect, mock, test, } from "bun:test";
import * as realGc from "./agent/api/gc";
import * as realCleanup from "./agent/cleanup";
import { loadConfig, } from "./config/load";
import type { Db, } from "./db";
import type { createApp as CreateApp, } from "./elysia-app";
import { createTestDb, destroyTestDb, type TestDb, } from "./test-utils/create-test-db";
import { describeOrSkip, ISOLATED, } from "./test-utils/isolate-only";

let cleanupStarts = 0;
let gcStarts = 0;

let createApp: typeof CreateApp;

if (ISOLATED) {
  mock.module("./agent/cleanup", () => ({
    ...realCleanup,
    startWorktreeCleanup: () => {
      cleanupStarts++;
      return () => {};
    },
  }),);

  mock.module("./agent/api/gc", () => ({
    ...realGc,
    scheduleWorktreeGc: () => {
      gcStarts++;
      return () => {};
    },
  }),);
  // Dynamic import: the module mocks above must register before elysia-app
  // evaluates its imports (a static import would bind the real timers).

  ({ createApp, } = await import("./elysia-app"));
}

describeOrSkip("createApp worktree timers", () => {
  test("starts one hourly worktree cleanup timer", async () => {
    let fixture: TestDb | null = null;
    try {
      fixture = await createTestDb();
      const config = loadConfig();
      config.auth.required = false;
      const app = createApp({
        database: fixture.db as Db,
        config,
        startScheduler: false,
        handleNonApiRequest: async () => new Response("nf", { status: 404, },),
        handleApiRequest: async () => new Response("nf", { status: 404, },),
      },);

      expect(cleanupStarts,).toBe(1,);
      expect(gcStarts,).toBe(0,);

      app.listen(0,);
      await app.stop();
    } finally {
      if (fixture !== null) { await destroyTestDb(fixture,); }
    }
  });
},);

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Boot-order contract: production boot must not let a cron tick race DB
 * migrations on a fresh database. `createApp` therefore only starts the
 * scheduler by default; with `startScheduler: false` it starts nothing and
 * `getScheduler()` stays null until the caller starts it post-migration.
 */

import { afterEach, describe, expect, test, } from "bun:test";
import { loadConfig, } from "./config/load";
import { getScheduler, setScheduler, } from "./cron";
import type { Db, } from "./db";
import { createApp, } from "./elysia-app";
import { createTestDb, destroyTestDb, type TestDb, } from "./test-utils/create-test-db";

let fixture: TestDb | null = null;

afterEach(async () => {
  getScheduler()?.stop();
  setScheduler(null,);
  if (fixture !== null) {
    await destroyTestDb(fixture,);
    fixture = null;
  }
},);

/**
 * @returns Per-test database handle
 */
async function testDb(): Promise<Db> {
  fixture = await createTestDb();
  return fixture.db as Db;
}

/**
 * @param startScheduler AppDeps scheduler switch under test
 * @returns The built app
 */
async function buildApp(startScheduler?: boolean,) {
  const database = await testDb();
  const config = loadConfig();
  config.auth.required = false;
  return createApp({
    database,
    config,
    ...(startScheduler === undefined ? {} : { startScheduler, }),
    handleNonApiRequest: async () => new Response("nf", { status: 404, },),
    handleApiRequest: async () => new Response("nf", { status: 404, },),
  },);
}

describe("createApp scheduler boot order", () => {
  test("startScheduler:false leaves no active scheduler (caller starts it after migrations)", async () => {
    await buildApp(false,);
    expect(getScheduler(),).toBeNull();
  });

  test("default starts the scheduler as before", async () => {
    await buildApp();
    expect(getScheduler(),).not.toBeNull();
  });

  test("onStop stops a scheduler published after build (startScheduler:false)", async () => {
    const app = await buildApp(false,);
    let stopped = false;
    setScheduler({
      stop: () => {
        stopped = true;
      },
      getStatus: () => [],
      runOnce: async () => undefined,
    },);

    app.listen(0,);
    await app.stop();
    expect(stopped,).toBe(true,);
  });
});

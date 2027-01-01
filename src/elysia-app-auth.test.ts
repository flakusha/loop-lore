// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Auth-boundary coverage for the app derive: a presented off-surface
 * integration token must resolve to a null-user context and be 401'd by the
 * guard when auth is required - never the solo fallback.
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

describe("createApp auth boundary", () => {
  test("an off-surface integration token is 401, never the solo fallback", async () => {
    fixture = await createTestDb();
    const config = loadConfig();
    config.auth.required = true;
    const app = createApp({
      database: fixture.db as Db,
      config,
      startScheduler: false,
      handleNonApiRequest: async () => new Response("nf", { status: 404, },),
      handleApiRequest: async () => new Response("nf", { status: 404, },),
    },);

    const response = await app.handle(
      new Request("http://localhost/api/v1/anything", {
        headers: { authorization: "Bearer llri_not-a-real-token", },
      },),
    );

    expect(response.status,).toBe(401,);
  });
});

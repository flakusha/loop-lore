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
import { resolveFeatures, } from "./features/resolve";
import type { FeatureSurface, } from "./features/surface";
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
 * Knobs for the app under test: capability surface, asset subsystem and the
 * API dispatcher stub.
 */
interface BuildOverrides {
  features?: FeatureSurface;
  /** Boot with the asset subsystem disabled (config.assets.enabled = false). */
  assetsEnabled?: boolean;
  /** Replace the stubbed API dispatcher, e.g. to throw from a handler. */
  handleApiRequest?: () => Promise<Response>;
}

/**
 * @param startScheduler AppDeps scheduler switch under test
 * @param overrides Optional surface/config/dispatcher overrides
 * @returns The built app
 */
async function buildApp(startScheduler?: boolean, overrides: BuildOverrides = {},) {
  const database = await testDb();
  const config = loadConfig();
  config.auth.required = false;
  // Solo harness: requests carry no cookies/bearer, and a seeded instance
  // env (AUTH_CSRF_SECRET/AUTH_JWT_SECRET) would switch CSRF on and 403
  // the tokenless upload POST before the disabled-gate responses run.
  config.auth.jwtSecret = "";
  config.auth.csrfSecret = "";
  if (overrides.assetsEnabled === false) { config.assets.enabled = false; }
  return createApp({
    database,
    config,
    ...(overrides.features === undefined ? {} : { features: overrides.features, }),
    ...(startScheduler === undefined ? {} : { startScheduler, }),
    handleNonApiRequest: async () => new Response("nf", { status: 404, },),
    handleApiRequest: overrides.handleApiRequest ?? (async () => new Response("nf", { status: 404, },)),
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
      catchUp: async () => {},
    },);

    app.listen(0,);
    await app.stop();
    expect(stopped,).toBe(true,);
  });
});

describe("createApp error boundary", () => {
  test("thrown handler error answers 500 and releases the tracked request", async () => {
    const app = await buildApp(undefined, {
      handleApiRequest: async () => {
        throw new Error("boom",);
      },
    },);

    const res = await app.handle(new Request("http://localhost/api/v1/explode",),);
    expect(res.status,).toBe(500,);
    const body = await res.json();
    expect(body.code,).toBe("SERVER_ERROR",);
  });
});

describe("createApp multipart upload route", () => {
  test("answers 404 when the generation feature is off", async () => {
    const app = await buildApp(undefined, {
      features: { ...resolveFeatures("full",), generation: false, },
    },);

    const res = await app.handle(
      new Request("http://localhost/api/v1/assets", { method: "POST", body: "x", },),
    );

    expect(res.status,).toBe(404,);
  });

  test("answers 404 with the disabled reason when the asset system is off", async () => {
    const app = await buildApp(undefined, { assetsEnabled: false, },);

    const res = await app.handle(
      new Request("http://localhost/api/v1/assets", { method: "POST", body: "x", },),
    );

    expect(res.status,).toBe(404,);
    const text = await res.text();
    expect(text,).toContain("Asset system is disabled",);
  });
});

describe("createApp unversioned api redirect", () => {
  test("308-redirects /api/{resource} to /api/v1/{resource}", async () => {
    const app = await buildApp();

    const res = await app.handle(new Request("http://localhost/api/legacy-thing?x=1",),);
    expect(res.status,).toBe(308,);
    expect(res.headers.get("location",),).toBe("/api/v1/legacy-thing?x=1",);
    expect(res.headers.get("x-api-version",),).toBe("v1",);
  });
});

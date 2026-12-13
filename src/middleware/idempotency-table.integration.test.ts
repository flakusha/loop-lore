// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Integration test for the idempotent() middleware wired into an Elysia app
 * with the TABLE backend.
 *
 * Mirrors the structure of `idempotency.integration.test.ts` but exercises
 * the cross-process / cross-restart replay path through the
 * `request_results` table (via `createAsyncStore`):
 *   - first POST persists to the table
 *   - a fresh backend over the same DB hydrates on the next request and
 *     replays the persisted response
 *   - X-Idempotency-Bypass still skips the cache
 *   - user-scoping prevents cross-user replay
 *   - 4xx response is not cached and slot is released
 *
 * @see BUG-middleware-idempotency-table-backend-unimplemented.md
 */

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import { type AsyncStore, createAsyncStore, } from "../async";
import { createTestDb, type TestDb, } from "../test-utils/create-test-db";
import { IDEMPOTENCY_BYPASS_HEADER, idempotent, } from "./idempotency";
import { requestIdMiddleware, } from "./request-id";

interface SetupOpts {
  handler: (ctx: { body: unknown; request: Request },) => Response | Promise<Response>;
}

type DerivedCtx = {
  request: Request;
  route?: string;
  requestId?: string;
  userId?: string | null;
  response?: unknown;
};

/**
 * Build a minimal app with request-id derive + idempotent before/afterHandle
 * bound to the table backend.
 */
function setup(opts: SetupOpts, asyncStore: AsyncStore,) {
  const idem = idempotent({ backend: "table", asyncStore, },);
  const app = new Elysia()
    .derive(requestIdMiddleware(),)
    .derive((ctx,) => ({
      userId: ctx.request.headers.get("x-user-id",),
    }))
    .onBeforeHandle((rawCtx,) => {
      const ctx = rawCtx as unknown as DerivedCtx;
      return idem.beforeHandle({
        request: ctx.request,
        route: ctx.route,
        requestId: ctx.requestId,
        userId: ctx.userId ?? null,
      },);
    },)
    .onAfterHandle((rawCtx,) => {
      const ctx = rawCtx as unknown as DerivedCtx;
      const requestId = ctx.requestId;
      if (!requestId) { return; }
      const response = ctx.response;
      if (!(response instanceof Response) || response.status >= 300) {
        idem.release({
          method: ctx.request.method,
          route: ctx.route ?? "?",
          requestId,
          userId: ctx.userId ?? null,
          resolvedPath: new URL(ctx.request.url,).pathname,
        },);

        return;
      }

      idem.recordResponse({
        method: ctx.request.method,
        route: ctx.route ?? "?",
        requestId,
        userId: ctx.userId ?? null,
        resolvedPath: new URL(ctx.request.url,).pathname,
        response,
      },);
    },);

  return app.post("/api/x", opts.handler,);
}

describe("idempotent (Elysia integration, table backend)", () => {
  let testDb: TestDb;
  let asyncStore: AsyncStore;

  beforeEach(async () => {
    testDb = await createTestDb();
    asyncStore = createAsyncStore(testDb.db,);
  },);

  afterEach(async () => {
    if (asyncStore) { await asyncStore.flush(); }
    if (testDb?.db) { await testDb.db.destroy(); }
  },);

  test("first POST runs the handler and persists the response to the table", async () => {
    let runs = 0;
    const app = setup({
      handler: () => {
        runs++;
        return new Response("ok-first", { status: 201, headers: { "x-trace": "t1", }, },);
      },
    }, asyncStore,);

    const res = await app.handle(
      new Request("http://localhost/api/x", {
        method: "POST",
        headers: { "x-request-id": "r-tbl-1", "content-type": "application/json", },
        body: "{}",
      },),
    );

    expect(res.status,).toBe(201,);
    expect(await res.text(),).toBe("ok-first",);
    expect(runs,).toBe(1,);
    await asyncStore.flush();

    // The cache key carries the resolved path: `METHOD ROUTE USER REQUEST_ID PATH`.
    const row = await asyncStore.read("POST /api/x anon r-tbl-1 /api/x",);
    expect(row?.status,).toBe("complete",);
    expect(row?.responseBody,).toBe("ok-first",);
    expect(row?.responseHeaders,).toMatchObject({ "x-trace": "t1", },);
  });

// hint: Logic changed on both sides. Requires understanding intent of each change.
  test("the first re-fire after a restart replays the persisted response", async () => {
    let runs = 0;
    const app1 = setup({
      handler: () => {
        runs++;
        return new Response("persisted-body", { status: 201, headers: { "x-trace": "p1", }, },);
      },
    }, asyncStore,);

    const first = await app1.handle(
      new Request("http://localhost/api/x", {
        method: "POST",
        headers: { "x-request-id": "r-tbl-restart", "content-type": "application/json", },
        body: "{}",
      },),
    );

    expect(await first.text(),).toBe("persisted-body",);
    expect(runs,).toBe(1,);
    await asyncStore.flush();

    // Fresh factory = fresh process-local cache; only the DB survives.
    const app2 = setup({
      handler: () => {
        runs++;
        return new Response("should-not-run", { status: 201, },);
      },
    }, asyncStore,);

    const replay = await app2.handle(
      new Request("http://localhost/api/x", {
        method: "POST",
        headers: { "x-request-id": "r-tbl-restart", "content-type": "application/json", },
        body: "{}",
      },),
    );

    expect(replay.status,).toBe(201,);
    expect(await replay.text(),).toBe("persisted-body",);
    expect(replay.headers.get("x-trace",),).toBe("p1",);
    // The handler must not run a second time on the first post-restart re-fire.
    expect(runs,).toBe(1,);
  });

  test("X-Idempotency-Bypass: 1 runs the handler instead of replaying", async () => {
    let runs = 0;
    const app = setup({
      handler: () => {
        runs++;
        return new Response(`run-${runs}`, { status: 201, },);
      },
    }, asyncStore,);

    await app.handle(
      new Request("http://localhost/api/x", {
        method: "POST",
        headers: { "x-request-id": "r-tbl-3", "content-type": "application/json", },
        body: "{}",
      },),
    );

    await asyncStore.flush();

    const res = await app.handle(
      new Request("http://localhost/api/x", {
        method: "POST",
        headers: {
          "x-request-id": "r-tbl-3",
          [IDEMPOTENCY_BYPASS_HEADER]: "1",
          "content-type": "application/json",
        },
        body: "{}",
      },),
    );

    expect(await res.text(),).toBe("run-2",);
    expect(runs,).toBe(2,);
  });

  test("cross-user isolation: distinct x-user-id on the same X-Request-Id do NOT share cache", async () => {
    let runs = 0;
    const app = setup({
      handler: () => {
        runs++;
        return new Response(JSON.stringify({ n: runs, },), {
          status: 201,
          headers: { "content-type": "application/json", },
        },);
      },
    }, asyncStore,);

    const a1 = await app.handle(
      new Request("http://localhost/api/x", {
        method: "POST",
        headers: { "x-request-id": "r-tbl-shared", "x-user-id": "user-A", "content-type": "application/json", },
        body: "{}",
      },),
    );

    expect(a1.status,).toBe(201,);
    expect(await a1.json(),).toEqual({ n: 1, },);
    await asyncStore.flush();

    const b1 = await app.handle(
      new Request("http://localhost/api/x", {
        method: "POST",
        headers: { "x-request-id": "r-tbl-shared", "x-user-id": "user-B", "content-type": "application/json", },
        body: "{}",
      },),
    );

    expect(b1.status,).toBe(201,);
    expect(await b1.json(),).toEqual({ n: 2, },); // user-B's userId scopes the key
    expect(runs,).toBe(2,);
  });

  test("4xx response is NOT cached and slot is released so retry runs the handler", async () => {
    let runs = 0;
    const app = setup({
      handler: () => {
        runs++;
        return new Response("bad", { status: 400, },);
      },
    }, asyncStore,);

    const first = await app.handle(
      new Request("http://localhost/api/x", {
        method: "POST",
        headers: { "x-request-id": "r-tbl-4", "content-type": "application/json", },
        body: "{}",
      },),
    );

    expect(first.status,).toBe(400,);
    await asyncStore.flush();

    const second = await app.handle(
      new Request("http://localhost/api/x", {
        method: "POST",
        headers: { "x-request-id": "r-tbl-4", "content-type": "application/json", },
        body: "{}",
      },),
    );

    expect(second.status,).toBe(400,);
    expect(runs,).toBe(2,);
  });
});

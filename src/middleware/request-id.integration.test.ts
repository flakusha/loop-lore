// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Integration test for requestIdMiddleware Elysia derive wiring.
 *
 * Exercises the real Elysia derive chain (not the isolated unit helpers) to
 * verify the middleware:
 *   - echoes a valid client-supplied X-Request-Id back to the client,
 *   - generates a UUID when the header is missing,
 *   - generates a UUID when the supplied id is malformed,
 *   - honors the Idempotency-Key alias,
 *   - populates ctx.requestId for downstream handlers.
 * @see TASK-middleware-request-id-elysia-derive.md
 */

import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { flushActiveStore, setStore, } from "../async/store-registry";
import { loadConfig, } from "../config/load";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { createApp, } from "../elysia-app";
import { createLogger, } from "../logger";
import { createRequestHandler, } from "../server/handler";
import { createTestDb, } from "../test-utils/create-test-db";
import { requestIdMiddleware, } from "./request-id";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Minimal ctx shape the handler reads — keeps the test typed without `any`. */
interface EchoCtx {
  requestId: string;
  request: Request;
}

interface EchoBody {
  requestId: string;
  header: string | null;
}

/** Structural contract of `createRequestHandler`'s returned handler. */
type RequestIdHandler = (request: Request,) => Promise<Response | undefined>;

/** Build a minimal app with the request-id derive + an echo route. */
function makeApp() {
  let seen: string | null = null;
  const app = new Elysia()
    .derive(requestIdMiddleware(),)
    .get("/echo", (ctx: EchoCtx,) => {
      seen = ctx.requestId;
      const body: EchoBody = {
        requestId: ctx.requestId,
        header: ctx.request.headers.get("x-request-id",),
      };

      return body;
    },);

  return { app, getSeen: () => seen, };
}

describe("requestIdMiddleware (Elysia derive integration)", () => {
  test("echoes a valid client-supplied X-Request-Id back to the client", async () => {
    const { app, } = makeApp();
    const res = await app.handle(
      new Request("http://localhost/echo", { headers: { "x-request-id": "client-abc-123", }, },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as EchoBody;
    expect(body.requestId,).toBe("client-abc-123",);
    expect(body.header,).toBe("client-abc-123",);
  });

  test("generates a UUID when the X-Request-Id header is missing", async () => {
    const { app, } = makeApp();
    const res = await app.handle(new Request("http://localhost/echo",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as EchoBody;
    expect(body.requestId,).toMatch(UUID_RE,);
    expect(body.header,).toBe(body.requestId,); // header populated from ctx id
  });

  test("generates a UUID when the supplied id is malformed (control chars)", async () => {
    const { app, } = makeApp();
    const res = await app.handle(
      new Request("http://localhost/echo", { headers: { "x-request-id": "has space;DROP", }, },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as EchoBody;
    expect(body.requestId,).toMatch(UUID_RE,);
    expect(body.requestId.startsWith("has",),).toBe(false,); // bad input NOT echoed
  });

  test("generates a UUID when the supplied id is oversized", async () => {
    const { app, } = makeApp();
    const res = await app.handle(
      new Request("http://localhost/echo", { headers: { "x-request-id": "a".repeat(200,), }, },),
    );

    const body = await res.json() as EchoBody;
    expect(body.requestId,).toMatch(UUID_RE,);
  });

  test("honors the Idempotency-Key alias when X-Request-Id is absent", async () => {
    const { app, } = makeApp();
    const res = await app.handle(
      new Request("http://localhost/echo", { headers: { "idempotency-key": "idem-key-7", }, },),
    );

    const body = await res.json() as EchoBody;
    expect(body.requestId,).toBe("idem-key-7",);
    expect(body.header,).toBe("idem-key-7",); // canonical header set from alias
  });

  test("prefers X-Request-Id over Idempotency-Key when both present", async () => {
    const { app, } = makeApp();
    const res = await app.handle(
      new Request("http://localhost/echo", {
        headers: { "x-request-id": "primary", "idempotency-key": "fallback", },
      },),
    );

    const body = await res.json() as EchoBody;
    expect(body.requestId,).toBe("primary",);
  });

  test("populates ctx.requestId for downstream handlers", async () => {
    const { app, getSeen, } = makeApp();
    await app.handle(
      new Request("http://localhost/echo", { headers: { "x-request-id": "downstream-check", }, },),
    );

    expect(getSeen(),).toBe("downstream-check",);
  });

  test("every request gets a distinct id when header is absent", async () => {
    const { app, } = makeApp();
    const seen = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const res = await app.handle(new Request("http://localhost/echo",),);
      const body = await res.json() as EchoBody;
      seen.add(body.requestId,);
    }

    expect(seen.size,).toBe(5,); // all distinct
  });
});

describe("requestIdMiddleware (real migrated route: GET /api/v1/health)", () => {
  let db: Kysely<DB>;
  let config: Config;
  let app: Elysia;
  let handle: RequestIdHandler;
  let owner: string | null;

  function healthRequest(headers: Record<string, string> = {},): Request {
    return new Request("http://localhost/api/v1/health", { headers, },);
  }

  async function callHandler(request: Request,): Promise<Response> {
    const res = await handle(request,);
    if (res === undefined) { throw new Error("expected a response",); }
    return res;
  }

  beforeAll(async () => {
    const logger = createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    config = loadConfig();
    config.cron.enabled = false;
    app = createApp({
      database: db,
      config,
      startScheduler: false,
      handleNonApiRequest: async () => new Response("nf", { status: 404, },),
      handleApiRequest: async () => new Response("nf", { status: 404, },),
    },) as unknown as Elysia;

    // Probe route registered after createApp(): every app-level global derive
    // (request id + API version) applies, so one handler can read both fields.
    app.get("/__probe/request-context", (ctx,) => {
      const probe = ctx as unknown as { apiVersion?: string; requestId?: string };
      return { apiVersion: probe.apiVersion, requestId: probe.requestId, };
    },);

    handle = createRequestHandler(app, config, logger,);

    // Auth derive resolves the local single-user owner (or null when
    // unauthenticated) and stamps/removes x-user-id on the same Request; read
    // it back so lifecycle rows can be seeded under the matching owner.
    const warm = healthRequest();
    await app.handle(warm,);
    owner = warm.headers.get("x-user-id",);
  },);

  afterAll(async () => {
    await flushActiveStore();
    setStore(null,);
    await db.destroy();
  },);

  test("valid client-supplied X-Request-Id is preserved on the real route", async () => {
    const req = healthRequest({ "x-request-id": "client-abc-123", },);
    const res = await app.handle(req,);
    expect(res.status,).toBe(200,);
    expect(req.headers.get("x-request-id",),).toBe("client-abc-123",);
  });

  test("missing header resolves to a UUID on the real route", async () => {
    const req = healthRequest();
    const res = await app.handle(req,);
    expect(res.status,).toBe(200,);
    expect(req.headers.get("x-request-id",),).toMatch(UUID_RE,);
  });

  test("malformed id (control chars) is replaced with a UUID on the real route", async () => {
    const req = healthRequest({ "x-request-id": "bad\tid", },);
    const res = await app.handle(req,);
    expect(res.status,).toBe(200,);
    const id = req.headers.get("x-request-id",);
    expect(id,).toMatch(UUID_RE,);
    expect(id,).not.toContain("bad",);
  });

  test("oversized id is replaced with a UUID on the real route", async () => {
    const req = healthRequest({ "x-request-id": "a".repeat(200,), },);
    const res = await app.handle(req,);
    expect(res.status,).toBe(200,);
    expect(req.headers.get("x-request-id",),).toMatch(UUID_RE,);
  });

  test("Idempotency-Key alias resolves on the real route", async () => {
    const req = healthRequest({ "idempotency-key": "idem-key-7", },);
    const res = await app.handle(req,);
    expect(res.status,).toBe(200,);
    expect(req.headers.get("x-request-id",),).toBe("idem-key-7",);
  });

  test("ctx.requestId is populated for a downstream handler on the real route", async () => {
    const requestId = `real-route-rr-${crypto.randomUUID()}`;
    await db.insertInto("request_results",).values({
      id: requestId,
      method: "GET",
      route_pattern: "/api/v1/health",
      user_id: owner,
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

    const req = healthRequest({ "x-request-id": requestId, },);
    const res = await app.handle(req,);
    expect(res.status,).toBe(200,);
    expect(req.headers.get("x-request-id",),).toBe(requestId,);

    await flushActiveStore();

    const row = await db
      .selectFrom("request_results",)
      .selectAll()
      .where("id", "=", requestId,)
      .executeTakeFirst();

    expect(row?.status,).toBe("complete",);
    expect(row?.response_status,).toBe(200,);
  });

  test("full request handler response carries the resolved X-Request-Id", async () => {
    const valid = await callHandler(healthRequest({ "x-request-id": "caller-id-123", },),);
    expect(valid.status,).toBe(200,);
    expect(valid.headers.get("X-Request-Id",),).toBe("caller-id-123",);

    const missing = await callHandler(healthRequest(),);
    expect(missing.status,).toBe(200,);
    expect(missing.headers.get("X-Request-Id",),).toMatch(UUID_RE,);

    const malformed = await callHandler(healthRequest({ "x-request-id": "bad\tid", },),);
    expect(malformed.status,).toBe(200,);
    const malformedId = malformed.headers.get("X-Request-Id",);
    expect(malformedId,).toMatch(UUID_RE,);
    expect(malformedId,).not.toContain("bad",);

    const oversized = await callHandler(healthRequest({ "x-request-id": "a".repeat(200,), },),);
    expect(oversized.status,).toBe(200,);
    expect(oversized.headers.get("X-Request-Id",),).toMatch(UUID_RE,);

    const alias = await callHandler(healthRequest({ "idempotency-key": "idem-key-7", },),);
    expect(alias.status,).toBe(200,);
    expect(alias.headers.get("X-Request-Id",),).toBe("idem-key-7",);
  });

  test("ctx.apiVersion and ctx.requestId are both populated downstream", async () => {
    const res = await app.handle(
      new Request("http://localhost/__probe/request-context", {
        headers: { "x-request-id": "order-proof", },
      },),
    );

    expect(res.status,).toBe(200,);
    expect(await res.json(),).toEqual({ apiVersion: "1", requestId: "order-proof", },);
  });

  test("unsupported API version still returns the 400 envelope", async () => {
    const res = await app.handle(new Request("http://localhost/api/v2/health",),);

    expect(res.status,).toBe(400,);
    const body = await res.text();
    expect(body,).toContain("Unsupported API version",);
    expect(body,).toContain("BAD_REQUEST",);
  });
});

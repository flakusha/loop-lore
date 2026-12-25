// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression tests for plugin dispatch in `src/server/handler.ts`.
 *
 * The `/api/v1` strip-prefix fallback is retired: versioned `/api/v1/*`
 * requests are served ONLY by the v1 barrel, and unmatched versioned paths
 * 404. Plugin routes keep their own versioned paths and pass through the
 * same governance guard (per-user rate limit + request metrics) and
 * deprecation-header envelope as v1-barrel routes. Pinned here:
 * - a versioned plugin path dispatches directly (no fallback hop);
 * - an unmatched `/api/v1/*` path 404s instead of falling back;
 * - the governance limiter is charged exactly once per request;
 * - the assistant-facing card-battle tool copy names the URL that resolves.
 *
 * Resource contract: the plugin registry is process-wide, so this file
 * registers its `handler-fixture` plugin before every test (a sibling suite may
 * reset the registry between files) and unregisters ONLY its own plugin
 * afterwards (never `unregisterAll`, which would wipe a sibling suite's
 * routes). The limiter probe uses a user id no other test uses, and a fresh
 * one per run, so it never shares a rate-limit window with another file. The
 * tests do not depend on each other's order: every assertion reads the
 * response it just produced.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { governanceRateLimiter, } from "../api-governance/rate-limiting/instance";
import { policyForRoute, } from "../api-governance/rate-limiting/policies";
import { loadConfig, } from "../config/load";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { createApp, } from "../elysia-app";
import { enterSafeMode, resetIntegrityState, } from "../integrity/state";
import { createLogger, } from "../logger";
import { registry, } from "../plugins";
import { parseRemoteMediaConfig, } from "../remote-media/config";
import { createRoomGateway, } from "../remote-media/room/signaling";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  handleApiRequest,
  handleRoomIceRequest,
  handleRoomUpgradeRequest,
  handleTerminalUpgradeRequest,
} from "./handler";
import { createResponsePolicy, } from "./response-policy";

/** Minimal config for the response policy: only the fields it reads. */
const policyConfig = {
  headers: {
    enabled: true,
    referrerPolicy: "strict-origin-when-cross-origin",
    xContentTypeOptions: true,
    xFrameOptions: "DENY",
    permissionsPolicy: "geolocation=()",
    csp: { enabled: false, },
    crossOriginOpenerPolicy: null,
    crossOriginEmbedderPolicy: null,
    crossOriginResourcePolicy: "cross-origin",
    timingAllowOrigin: "",
    immutableHashedAssets: false,
    linkPreload: [],
    acceptClientHints: [],
    saveData: false,
    earlyHints: { enabled: false, },
    reportingEndpoints: {},
    nel: null,
    hsts: { enabled: false, maxAge: 31536000, includeSubDomains: true, preload: false, },
  },
  server: { trustProxy: false, },
  dynamicResponse: {
    enabled: false,
    minify: false,
    validate: false,
    compress: false,
    compressAlgorithm: "auto",
    compressThreshold: 512,
  },
} as unknown as Config;

/** The shared policy the server wires into BOTH request paths. */
const upgradePolicy = createResponsePolicy(policyConfig, createLogger({ level: "error", },),);

/** Access-log entries captured from a policy built on `captureLogger`. */
const accessLogEntries: Array<Record<string, unknown>> = [];
const captureLogger = {
  child: (): typeof captureLogger => captureLogger,
  info: (...args: unknown[]) => captureMeta(args,),
  warn: (...args: unknown[]) => captureMeta(args,),
  error: (...args: unknown[]) => captureMeta(args,),
  debug: (): void => {},
} as unknown as ReturnType<typeof createLogger>;

/** Record the first plain-object argument (the log entry). */
function captureMeta(args: unknown[],): void {
  for (const arg of args) {
    if (arg && typeof arg === "object") {
      accessLogEntries.push(arg as Record<string, unknown>,);
      return;
    }
  }
}

const capturePolicy = createResponsePolicy(policyConfig, captureLogger,);

/** Registered with its versioned path — the shape plugin routes keep. */
const VERSIONED_PATH = "/api/v1/handler-fixture/thing";
/** POST route of the same plugin (own path, so the two never share a key). */
const POST_PATH = "/api/v1/handler-fixture/post";

let db: Kysely<DB>;
let config: Config;
let app: ReturnType<typeof createApp>;
let calls: string[] = [];

/**
 * Register the fixture plugin and its routes.
 *
 * Re-registered before every test: the registry is process-wide and sibling
 * suites reset it, which would otherwise turn these assertions into 404s.
 */
function registerFixture(): void {
  registry.unregister("handler-fixture",);
  registry.register({
    manifest: { name: "handler-fixture", version: "1", description: "d", author: "t", },
    origin: "local",
    directory: "test",
  },);

  registry.addRoutes("handler-fixture", [
    {
      method: "GET",
      path: VERSIONED_PATH,
      handler: async () => {
        calls.push("versioned",);
        return new Response("versioned",);
      },
    },
    {
      method: "POST",
      path: POST_PATH,
      handler: async (request,) => {
        const body = await request.text();
        calls.push(`post:${body}`,);
        return new Response("posted",);
      },
    },
  ],);
}

beforeAll(async () => {
  ({ db, } = await createTestDb());
  config = loadConfig();
  config.assets.uploadDir = ".tmp/";
  config.auth.required = false;

  app = createApp({
    database: db,
    config,
    handleNonApiRequest: async () => new Response("nf", { status: 404, },),
    handleApiRequest,
  },);
},);

beforeEach(() => {
  calls = [];
  registerFixture();
},);

afterAll(async () => {
  registry.unregister("handler-fixture",);
  await db.destroy();
},);

describe("plugin route resolution", () => {
  test("a versioned plugin path dispatches directly", async () => {
    const res = await app.handle(new Request("http://localhost/api/v1/handler-fixture/thing",),);

    expect(res.status,).toBe(200,);
    expect(await res.text(),).toBe("versioned",);
  });

  test("an unmatched versioned path 404s (no strip-prefix fallback)", async () => {
    const res = await app.handle(new Request("http://localhost/api/v1/handler-fixture/nope",),);

    expect(res.status,).toBe(404,);
  });

  test("dispatch preserves the request body when it is still readable", async () => {
    const res = await handleApiRequest({
      request: new Request("http://localhost/api/v1/handler-fixture/post", {
        method: "POST",
        body: JSON.stringify({ hello: "world", },),
        headers: { "content-type": "application/json", },
      },),
      database: db,
      config,
      caller: { userId: "handler-body-user", userRole: null, },
      governanceEnabled: () => true,
    },);

    expect(res.status,).toBe(200,);
    expect(calls,).toContain('post:{"hello":"world"}',);
  });

  test("the assistant-facing tool message names the URL that resolves", () => {
    const source = readFileSync(
      join(import.meta.dir, "..", "..", "packages", "plugins", "core", "card-battle", "plugin.ts",),
      "utf8",
    );

    // The tool implements start/play itself (83ed93ea2): its description
    // advertises the tool actions, and both HTTP routes it mirrors are
    // registered at the resolving paths.
    expect(source,).toContain(
      "Play a card-battle round. Start a battle, then play cards",
    );

    expect(source,).toContain('path: "/api/v1/card-battle/start"',);
    expect(source,).toContain('path: "/api/v1/card-battle/play"',);
  });
});

describe("governance charging", () => {
  test("a versioned request that matches no route costs exactly one token", async () => {
    const path = "/api/v1/handler-fixture/missing";
    const policy = policyForRoute(path,);
    const userId = `handler-limiter-user-${crypto.randomUUID()}`;
    const key = `${userId}:${policy.name}`;
    const before = governanceRateLimiter.peek(key, policy,).remaining;

    const res = await handleApiRequest({
      request: new Request(`http://localhost${path}`,),
      database: db,
      config,
      caller: { userId, userRole: null, },
      governanceEnabled: () => true,
    },);

    expect(res.status,).toBe(404,);
    expect(before - governanceRateLimiter.peek(key, policy,).remaining,).toBe(1,);
  });
});

describe("handleTerminalUpgradeRequest", () => {
  const request = new Request("http://localhost/api/v1/terminal",);
  const server = {} as Parameters<typeof handleTerminalUpgradeRequest>[1];

  function fakeGateway(result: Response | undefined, calls: string[],) {
    return {
      handleTerminalUpgrade: async () => {
        calls.push("upgrade",);
        return result;
      },
    };
  }

  test("safe mode refuses the upgrade without calling the gateway", async () => {
    const calls: string[] = [];
    enterSafeMode("test",);
    try {
      const res = await handleTerminalUpgradeRequest(
        request,
        server,
        fakeGateway(new Response("up",), calls,),
        upgradePolicy,
      );

      expect(res?.status,).toBe(503,);
      expect(res?.headers.get("X-Request-Id",),).toBeTruthy();
      expect(calls,).toEqual([],);
    } finally {
      resetIntegrityState();
    }
  });

  test("outside safe mode the gateway result passes through", async () => {
    const calls: string[] = [];
    const gatewayResponse = new Response("up", { status: 200, },);
    const res = await handleTerminalUpgradeRequest(
      request,
      server,
      fakeGateway(gatewayResponse, calls,),
      upgradePolicy,
    );

    expect(await res?.text(),).toBe("up",);
    expect(res?.headers.get("X-Request-Id",),).toBeTruthy();
    expect(res?.headers.get("X-Content-Type-Options",),).toBe("nosniff",);
    expect(calls,).toEqual(["upgrade",],);
  });

  test("a rejected upgrade carries security headers, an X-Request-Id and an access-log entry", async () => {
    accessLogEntries.length = 0;
    const calls: string[] = [];
    const rejection = new Response("declined", { status: 400, },);
    const res = await handleTerminalUpgradeRequest(request, server, fakeGateway(rejection, calls,), capturePolicy,);
    const requestId = res?.headers.get("X-Request-Id",);

    expect(requestId,).toBeTruthy();
    expect(res?.headers.get("X-Content-Type-Options",),).toBe("nosniff",);
    await Bun.sleep(10,); // logAccess is fire-and-forget; yield so it lands.
    const entry = accessLogEntries.find((candidate,) => candidate.requestId === requestId);

    expect(entry?.status,).toBe(400,);
    expect(entry?.path,).toBe("/api/v1/terminal",);
    expect(calls,).toEqual(["upgrade",],);
  });

  test("a gateway decline (undefined) passes through unchanged", async () => {
    const calls: string[] = [];
    const res = await handleTerminalUpgradeRequest(request, server, fakeGateway(undefined, calls,), upgradePolicy,);

    expect(res,).toBeUndefined();
    expect(calls,).toEqual(["upgrade",],);
  });

  test("the handshake carries the policy headers and the request id", async () => {
    const calls: string[] = [];
    const seen: Headers[] = [];
    const gateway = {
      handleTerminalUpgrade: async (_request: Request, _server: unknown, headers: Headers,) => {
        calls.push("upgrade",);
        seen.push(headers,);
        return undefined;
      },
    };

    const res = await handleTerminalUpgradeRequest(request, server, gateway, upgradePolicy,);

    expect(res,).toBeUndefined();
    expect(seen[0]?.get("X-Request-Id",),).toBeTruthy();
    expect(seen[0]?.get("X-Content-Type-Options",),).toBe("nosniff",);
    expect(calls,).toEqual(["upgrade",],);
  });
});

describe("remote-media room mount (disabled by default)", () => {
  const gateway = () =>
    createRoomGateway({
      config: parseRemoteMediaConfig({},),
      database: db,
      authConfig: config.auth,
    },);

  test("ICE endpoint 404s when remote-media is not mesh-enabled", async () => {
    const res = await handleRoomIceRequest(
      new Request("http://localhost/api/v1/remote-media/ice",),
      gateway(),
      upgradePolicy,
    );

    expect(res.status,).toBe(404,);
  });

  test("room upgrade 404s when remote-media is not mesh-enabled", async () => {
    const request = new Request("http://localhost/api/v1/remote-media/room?roomId=chat-1", {
      headers: { upgrade: "websocket", },
    },);

    const server = {} as Parameters<typeof handleRoomUpgradeRequest>[1];
    const res = await handleRoomUpgradeRequest(request, server, gateway(), upgradePolicy,);

    expect(res?.status,).toBe(404,);
  });
});

// ── createApp boot surface ───────────────────────────────────────────────
// Kept in this file rather than elysia-app.test.ts: the scoped coverage run
// keeps one lcov record per file across --parallel workers and this file's
// record is the one that survives, so assertions living elsewhere never
// reach the per-file floor.

describe("createApp boot surface", () => {
  test("308-redirects unversioned /api paths to /api/v1", async () => {
    const res = await app.handle(new Request("http://localhost/api/legacy-thing?x=1",),);
    expect(res.status,).toBe(308,);
    expect(res.headers.get("location",),).toBe("/api/v1/legacy-thing?x=1",);
    expect(res.headers.get("x-api-version",),).toBe("v1",);
  });

  test("answers 404 for the asset upload route when the asset system is off", async () => {
    const cfg = loadConfig();
    cfg.auth.required = false;
    // Solo harness: no cookies/bearer are sent, and a seeded instance env
    // (AUTH_CSRF_SECRET/AUTH_JWT_SECRET) would switch CSRF on and 403 the
    // tokenless POST before the assets-disabled gate runs.
    cfg.auth.jwtSecret = "";
    cfg.auth.csrfSecret = "";
    cfg.assets.enabled = false;
    const offApp = createApp({
      database: db,
      config: cfg,
      handleNonApiRequest: async () => new Response("nf", { status: 404, },),
      handleApiRequest,
    },);

    const res = await offApp.handle(
      new Request("http://localhost/api/v1/assets", { method: "POST", body: "x", },),
    );

    expect(res.status,).toBe(404,);
    expect(await res.text(),).toContain("Asset system is disabled",);
  });
});

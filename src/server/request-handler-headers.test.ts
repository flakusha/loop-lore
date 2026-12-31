// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Wiring regression tests: EVERY outgoing response passes through the
 * response-header policy (`createRequestHandler` in server/handler.ts).
 *
 * The policy ENGINE is unit-tested in src/middleware/response-headers.test.ts;
 * start.test.ts mocks this wrapper away, so nothing pinned that real responses
 * actually CARRY the headers. These tests wrap a stub fetchable app with the
 * real `createRequestHandler` and assert, per response class:
 *  - HTML entry: the full CSP directive set, X-Frame-Options DENY, nosniff,
 *    Referrer-Policy, Permissions-Policy;
 *  - API JSON: NO CSP (scope is HTML), `Cache-Control: no-store` default so
 *    authenticated responses are never cacheable, nosniff, X-Request-Id echo;
 *  - static bytes: Content-Type preserved verbatim + nosniff, 404s carry the set;
 *  - dynamic JSON: br compression when the client advertises it;
 *  - HSTS: present when the config enables it, absent when it does not.
 */
import { describe, expect, test, } from "bun:test";
import type { Config, HeadersConfig, } from "../config/schema";
import { createLogger, } from "../logger";
import { createRequestHandler, } from "./handler";

function headersConfig(overrides: Partial<HeadersConfig> = {},): HeadersConfig {
  const base: HeadersConfig = {
    enabled: true,
    referrerPolicy: "strict-origin-when-cross-origin",
    xContentTypeOptions: true,
    xFrameOptions: "DENY",
    permissionsPolicy: "geolocation=()",
    csp: {
      enabled: true,
      defaultSrc: ["'self'",],
      scriptSrc: ["'self'",],
      styleSrc: ["'self'", "'unsafe-inline'",],
      imgSrc: ["'self'", "data:",],
      fontSrc: ["'self'",],
      connectSrc: ["'self'", "wss:",],
      workerSrc: ["'self'", "blob:",],
      objectSrc: ["'none'",],
      baseUri: ["'self'",],
      frameAncestors: ["'none'",],
      formAction: ["'self'",],
      upgradeInsecureRequests: true,
      reportOnly: false,
    },
    crossOriginOpenerPolicy: null,
    crossOriginEmbedderPolicy: null,
    crossOriginResourcePolicy: "cross-origin",
    timingAllowOrigin: "",
    immutableHashedAssets: true,
    linkPreload: [],
    acceptClientHints: [],
    saveData: false,
    earlyHints: { enabled: false, },
    reportingEndpoints: {},
    nel: null,
    hsts: { enabled: false, maxAge: 31536000, includeSubDomains: true, preload: false, },
  };

  return { ...base, ...overrides, };
}

/** Minimal loadConfig-shaped config: only the fields the handler reads. */
function handlerConfig(
  headers: HeadersConfig,
  dynamicResponse: Record<string, boolean | string | number> = {},
): Config {
  return {
    headers,
    server: { trustProxy: false, },
    dynamicResponse: {
      enabled: false,
      minify: false,
      validate: false,
      compress: false,
      compressAlgorithm: "auto",
      compressThreshold: 512,
      ...dynamicResponse,
    },
  } as unknown as Config;
}

/** A stub upstream app serving one canned response per path. */
function stubApp(routes: Record<string, Response>,): { fetch: (request: Request,) => Response } {
  return {
    fetch: (request,) => {
      const route = routes[new URL(request.url,).pathname];
      if (!route) { return new Response("Not found", { status: 404, },); }
      return route;
    },
  };
}

const logger = createLogger({ level: "error", },);
const HTML_PAGE = "<!doctype html><html><body>page</body></html>";

function handlerWith(headers: HeadersConfig,): (request: Request,) => Promise<Response> {
  const app = stubApp({
    "/": new Response(HTML_PAGE, { headers: { "content-type": "text/html; charset=utf-8", }, },),
    "/api/v1/ping": Response.json({ ok: true, },),
    "/media/logo.png": new Response(new Uint8Array([137, 80, 78, 71,],), {
      headers: { "content-type": "image/png", },
    },),
  },);

  const handle = createRequestHandler(app, handlerConfig(headers,), logger,);
  return async (request,) => {
    const res = await handle(request,);
    if (res === undefined) { throw new Error("expected a response (no terminal configured)",); }
    return res;
  };
}

describe("createRequestHandler — HTML entry carries the page-header set", () => {
  const handle = handlerWith(headersConfig(),);

  test("CSP carries the configured directive set", async () => {
    const out = await handle(new Request("https://localhost/",),);
    const csp = out.headers.get("Content-Security-Policy",) ?? "";
    expect(csp,).toContain("default-src 'self'",);
    expect(csp,).toContain("script-src 'self'",);
    expect(csp,).toContain("frame-ancestors 'none'",);
    expect(csp,).toContain("object-src 'none'",);
    expect(csp,).toContain("base-uri 'self'",);
    expect(csp,).toContain("upgrade-insecure-requests",);
  });

  test("clickjacking, sniffing, referrer and permissions headers", async () => {
    const out = await handle(new Request("https://localhost/",),);
    expect(out.headers.get("X-Frame-Options",),).toBe("DENY",);
    expect(out.headers.get("X-Content-Type-Options",),).toBe("nosniff",);
    expect(out.headers.get("Referrer-Policy",),).toBe("strict-origin-when-cross-origin",);
    expect(out.headers.get("Permissions-Policy",),).toBe("geolocation=()",);
  });
});

describe("createRequestHandler — API JSON responses", () => {
  const handle = handlerWith(headersConfig(),);

  test("no CSP on JSON API responses (scope is HTML)", async () => {
    const out = await handle(new Request("https://localhost/api/v1/ping",),);
    expect(out.headers.get("Content-Security-Policy",),).toBeNull();
  });

  test("authenticated-route JSON defaults to Cache-Control: no-store", async () => {
    const out = await handle(
      new Request("https://localhost/api/v1/ping", { headers: { Authorization: "Bearer x", }, },),
    );

    expect(out.headers.get("Cache-Control",),).toBe("no-store",);
    expect(out.headers.get("X-Content-Type-Options",),).toBe("nosniff",);
  });

  test("route-set Cache-Control is preserved verbatim", async () => {
    const app = stubApp({
      "/api/v1/ping": new Response('{"ok":true}', {
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
        },
      },),
    },);

    const handle = createRequestHandler(app, handlerConfig(headersConfig(),), logger,);
    const out = await handle(new Request("https://localhost/api/v1/ping",),);
    if (out === undefined) { throw new Error("expected a response",); }
    expect(out.headers.get("Cache-Control",),).toBe("no-store",);
  });

  test("client X-Request-Id is echoed; absent ids are generated", async () => {
    const echoed = await handle(
      new Request("https://localhost/api/v1/ping", { headers: { "x-request-id": "caller-id-123", }, },),
    );

    expect(echoed.headers.get("X-Request-Id",),).toBe("caller-id-123",);

    const generated = await handle(new Request("https://localhost/api/v1/ping",),);
    const id = generated.headers.get("X-Request-Id",) ?? "";
    expect(id.length,).toBeGreaterThan(0,);
    expect(id,).not.toBe("caller-id-123",);
  });

  test("JSON bodies are compressed when client advertises br", async () => {
    const app = stubApp({
      "/api/v1/ping": new Response(".".repeat(2048,), {
        headers: { "content-type": "application/json", },
      },),
    },);

    const handle = createRequestHandler(
      app,
      handlerConfig(headersConfig(), { enabled: true, compress: true, },),
      logger,
    );

    const out = await handle(
      new Request("https://localhost/api/v1/ping", { headers: { "accept-encoding": "br", }, },),
    );

    if (out === undefined) { throw new Error("expected a response",); }
    expect(out.headers.get("content-encoding",),).toBe("br",);
    expect(out.headers.get("vary",),).toContain("Accept-Encoding",);
    await out.body?.cancel();
  });
});

describe("createRequestHandler — static bytes", () => {
  test("content-type is preserved verbatim and nosniff is added", async () => {
    const handle = handlerWith(headersConfig(),);
    const out = await handle(new Request("https://localhost/media/logo.png",),);
    expect(out.headers.get("Content-Type",),).toBe("image/png",);
    expect(out.headers.get("X-Content-Type-Options",),).toBe("nosniff",);
    await out.body?.cancel();
  });

  test("unknown paths still carry security headers on the 404", async () => {
    const handle = handlerWith(headersConfig(),);
    const out = await handle(new Request("https://localhost/no-such-route",),);
    expect(out.status,).toBe(404,);
    expect(out.headers.get("X-Frame-Options",),).toBe("DENY",);
    expect(out.headers.get("X-Content-Type-Options",),).toBe("nosniff",);
    expect(out.headers.get("Referrer-Policy",),).toBe("strict-origin-when-cross-origin",);
    await out.body?.cancel();
  });
});

describe("createRequestHandler — HSTS follows the config both ways", () => {
  test("emits HSTS on https when enabled", async () => {
    const handle = handlerWith(headersConfig({
      hsts: { enabled: true, maxAge: 31536000, includeSubDomains: true, preload: false, },
    },),);

    const out = await handle(new Request("https://localhost/",),);
    expect(out.headers.get("Strict-Transport-Security",),).toBe("max-age=31536000; includeSubDomains",);
  });

  test("omits HSTS when disabled (default dev config)", async () => {
    const handle = handlerWith(headersConfig(),);
    const out = await handle(new Request("https://localhost/",),);
    expect(out.headers.get("Strict-Transport-Security",),).toBeNull();
  });
});

describe("createRequestHandler — app.fetch rejection", () => {
  test("rejection passes through policy instead of bypassing wrapper (G-07)", async () => {
    const app = { fetch: () => Promise.reject(new Error("hook boom",),), };
    const handle = createRequestHandler(app, handlerConfig(headersConfig(),), logger,);
    const out = await handle(
      new Request("https://localhost/api/v1/ping", { headers: { "x-request-id": "rid-reject", }, },),
    );

    if (out === undefined) { throw new Error("expected a response",); }
    expect(out.status,).toBe(500,);
    expect(out.headers.get("X-Request-Id",),).toBe("rid-reject",);
    expect(out.headers.get("X-Content-Type-Options",),).toBe("nosniff",);
    expect(out.headers.get("Content-Security-Policy",),).toBeNull();
  });
});

describe("createRequestHandler — multiple Set-Cookie headers survive both rewraps", () => {
  test("ll_token + csrf_token stay separate through dynamic + header policies", async () => {
    const headers = new Headers({ "content-type": "application/json", },);

    headers.append("set-cookie", "ll_token=abc; Expires=Wed, 21 Oct 2026 07:28:00 GMT; HttpOnly; Path=/",);
    headers.append("set-cookie", "csrf_token=xyz; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/",);

    const app = stubApp({
      "/api/v1/ping": Response.json({ ok: true, }, { headers, },),
    },);

    const handle = createRequestHandler(
      app,
      handlerConfig(headersConfig(), { enabled: true, compress: true, },),
      logger,
    );

    const out = await handle(new Request("https://localhost/api/v1/ping",),);

    if (out === undefined) { throw new Error("expected a response",); }

    const cookies = typeof out.headers.getSetCookie === "function" ? out.headers.getSetCookie() : [];

    expect(cookies.length,).toBe(2,);
    expect(cookies[0],).toContain("ll_token=abc",);
    expect(cookies[1],).toContain("csrf_token=xyz",);
  });
});

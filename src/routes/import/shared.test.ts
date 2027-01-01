// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/routes/import/shared.test.ts
//
// Direct unit tests for the helpers shared by the remote character-source
// import routes: session auth, provider-error mapping and tag normalisation.
// `authenticate` is stubbed per test (restored after each) so the auth branches
// are driven without a database.
import { afterEach, describe, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { SourceBlockedError, SourceRateLimitedError, } from "../../characters/sources/rate-limiter";
import type { AuthConfig, } from "../../config/schema";
import type { DB, } from "../../db/schema";

const AUTH_CONFIG = {
  required: true,
  registrationOpen: false,
  sessionTimeoutHours: 24,
  maxSessionsPerUser: 5,
  demoUsername: "demo",
  demoAutoSetup: false,
  jwtSecret: "test-secret-must-be-at-least-32-chars-long-aaaa",
  legacyOpaqueTokenFallback: false,
} satisfies AuthConfig;

// authenticate is stubbed in every requireUser test, so this handle is only
// forwarded, never queried.
const DB_STUB = {} as unknown as Kysely<DB>;

const realAuthSnapshot: Record<string, unknown> = { ...(await import("../../middleware/auth")), };
let loadCount = 0;

afterEach(() => {
  mock.module("../../middleware/auth", () => realAuthSnapshot,);
},);

/**
 * Import a fresh shared.ts whose `authenticate` is the given stub.
 * @param authenticate - replacement for the auth middleware
 * @returns the shared module bound to the stub
 */
async function loadShared(authenticate: (args: unknown,) => Promise<unknown>,) {
  mock.module("../../middleware/auth", () => ({ ...realAuthSnapshot, authenticate, }),);
  loadCount += 1;
  return import(`./shared?stub=${loadCount}`);
}

const REQUEST = new Request("http://localhost/api/",);

describe("requireUser", () => {
  test("401 Response when the context carries no user id", async () => {
    const { requireUser, } = await loadShared(() =>
      Promise.resolve({ context: { userId: undefined, userRole: null, }, },)
    );

    const result = await requireUser({ request: REQUEST, }, DB_STUB, AUTH_CONFIG,);
    expect(result,).toBeInstanceOf(Response,);
    if (!(result instanceof Response)) { throw new Error("expected a Response",); }
    expect(result.status,).toBe(401,);
  });

  test("returns the user id and role on success", async () => {
    const { requireUser, } = await loadShared(() =>
      Promise.resolve({ context: { userId: "user-1", userRole: "admin", }, },)
    );

    expect(await requireUser({ request: REQUEST, }, DB_STUB, AUTH_CONFIG,),)
      .toEqual({ userId: "user-1", userRole: "admin", },);
  });

  test("propagates an auth Response unchanged", async () => {
    const denied = new Response("denied", { status: 403, },);
    const { requireUser, } = await loadShared(() => Promise.resolve(denied,));
    expect(await requireUser({ request: REQUEST, }, DB_STUB, AUTH_CONFIG,),).toBe(denied,);
  });
});

describe("sourceErrorResponse", () => {
  test("blocked source is 503 with code and retry hint", async () => {
    const { sourceErrorResponse, } = await import("./shared");
    const res = sourceErrorResponse(new SourceBlockedError(9000,),);
    expect(res.status,).toBe(503,);
    const body = await res.json() as { data?: { code?: string; retryAfterMs?: number } };
    expect(body.data?.code,).toBe("source_blocked",);
    expect(body.data?.retryAfterMs,).toBe(9000,);
  });

  test("rate limited source is 429 with code and retry hint", async () => {
    const { sourceErrorResponse, } = await import("./shared");
    const res = sourceErrorResponse(new SourceRateLimitedError(5000,),);
    expect(res.status,).toBe(429,);
    const body = await res.json() as { data?: { code?: string; retryAfterMs?: number } };
    expect(body.data?.code,).toBe("rate_limited",);
    expect(body.data?.retryAfterMs,).toBe(5000,);
  });

  test("status 400 is a bad request carrying the message", async () => {
    const { sourceErrorResponse, } = await import("./shared");
    const res = sourceErrorResponse(Object.assign(new Error("bad id",), { status: 400, },),);
    expect(res.status,).toBe(400,);
    const body = await res.json() as { error?: string };
    expect(body.error,).toBe("bad id",);
  });

  test("generic error is 502 without leaking upstream detail", async () => {
    const { sourceErrorResponse, } = await import("./shared");
    const res = sourceErrorResponse(new Error("upstream exploded at https://secret.example",),);
    expect(res.status,).toBe(502,);
    const body = await res.json() as { error?: string };
    expect(body.error,).toBe("Failed to fetch from character source",);
  });

  test("status-carrying upstream failure is 502 without leaking raw error", async () => {
    const { sourceErrorResponse, } = await import("./shared");
    const res = sourceErrorResponse(Object.assign(new Error("SQLITE_CONSTRAINT: secret table",), { status: 503, },),);
    expect(res.status,).toBe(502,);
    const body = await res.json() as { error?: string };
    expect(body.error,).toBe("Failed to fetch from character source",);
  });

  test("non-Error unknown is 502 with the default message", async () => {
    const { sourceErrorResponse, } = await import("./shared");
    const res = sourceErrorResponse("not an error",);
    expect(res.status,).toBe(502,);
    const body = await res.json() as { error?: string };
    expect(body.error,).toBe("Failed to fetch from character source",);
  });
});

describe("tagList", () => {
  test("undefined stays undefined", async () => {
    const { tagList, } = await import("./shared");
    expect(tagList(undefined,),).toBeUndefined();
  });

  test("comma string is split, trimmed and compacted", async () => {
    const { tagList, } = await import("./shared");
    expect(tagList(" fantasy, world ,, ",),).toEqual(["fantasy", "world",],);
  });

  test("array values are trimmed and passed through", async () => {
    const { tagList, } = await import("./shared");
    expect(tagList(["a", " b ",],),).toEqual(["a", "b",],);
  });

  test("empty after trimming is undefined", async () => {
    const { tagList, } = await import("./shared");
    expect(tagList(" , ",),).toBeUndefined();
    expect(tagList(["",],),).toBeUndefined();
  });
});
